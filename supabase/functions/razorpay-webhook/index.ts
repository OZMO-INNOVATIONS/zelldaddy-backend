// Edge Function: razorpay-webhook
// Authenticated exclusively via HMAC-SHA256 x-razorpay-signature on the RAW request body.
// Stores event_id for strict deduplication and safely handles delayed/out-of-order events.

import { errorResponse, logStructured, okResponse } from "../_shared/response.ts";
import { createServiceClient } from "../_shared/supabase.ts";
import { verifyWebhookSignature } from "../_shared/razorpay.ts";

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return errorResponse(req, 405, { code: "METHOD_NOT_ALLOWED", message: "Only POST is allowed" });
  }

  try {
    const webhookSecret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
    if (!webhookSecret) {
      return errorResponse(req, 500, { code: "CONFIG_ERROR", message: "Webhook secret not configured" });
    }

    const rawBody = await req.text();
    const signature = req.headers.get("x-razorpay-signature") ?? "";
    if (!signature) {
      return errorResponse(req, 401, { code: "MISSING_SIGNATURE", message: "Missing webhook signature" });
    }

    const valid = await verifyWebhookSignature(rawBody, signature, webhookSecret);
    if (!valid) {
      logStructured("warn", "razorpay_webhook_invalid_signature");
      return errorResponse(req, 401, { code: "INVALID_SIGNATURE", message: "Invalid webhook signature" });
    }

    const payload = JSON.parse(rawBody);
    const eventType = String(payload?.event ?? "unknown");
    const paymentEntity = payload?.payload?.payment?.entity;
    const orderId = paymentEntity?.order_id ?? payload?.payload?.order?.entity?.id ?? null;
    const paymentId = paymentEntity?.id ?? null;
    const eventId = req.headers.get("x-razorpay-event-id") ??
      `${eventType}:${orderId ?? ""}:${paymentId ?? ""}:${payload?.created_at ?? ""}`;

    const serviceClient = createServiceClient();

    // Record webhook event idempotently
    const { data: existingEvent } = await serviceClient
      .from("payment_webhook_events")
      .select("id, processed")
      .eq("event_id", eventId)
      .maybeSingle();

    if (existingEvent?.processed) {
      return okResponse(req, { status: "duplicate_ignored", event_id: eventId });
    }

    if (!existingEvent) {
      await serviceClient.from("payment_webhook_events").insert({
        event_id: eventId,
        event_type: eventType,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        payload,
        signature_verified: true,
        processed: false,
      });
    }

    let processingError: string | null = null;

    if ((eventType === "payment.captured" || eventType === "order.paid") && orderId && paymentId) {
      const { error } = await serviceClient.rpc("settle_verified_payment", {
        p_razorpay_order_id: orderId,
        p_razorpay_payment_id: paymentId,
        p_method: paymentEntity?.method ?? null,
        p_gateway_metadata: { source: "webhook", event_type: eventType, event_id: eventId },
      });
      if (error) processingError = error.message;
    } else if (eventType === "payment.failed" && orderId) {
      await serviceClient
        .from("payment_orders")
        .update({ status: "failed" })
        .eq("razorpay_order_id", orderId)
        .neq("status", "success");
    }

    await serviceClient
      .from("payment_webhook_events")
      .update({
        processed: processingError === null,
        processing_error: processingError,
        processed_at: processingError === null ? new Date().toISOString() : null,
      })
      .eq("event_id", eventId);

    if (processingError) {
      logStructured("error", "razorpay_webhook_processing_error", { event_id: eventId, error: processingError });
      return errorResponse(req, 500, { code: "WEBHOOK_PROCESSING_FAILED", message: "Retryable webhook error" });
    }

    logStructured("info", "razorpay_webhook_processed", { event_id: eventId, event_type: eventType });
    return okResponse(req, { status: "processed", event_id: eventId });
  } catch (err) {
    logStructured("error", "razorpay_webhook_exception", { error: String(err) });
    return errorResponse(req, 500, { code: "INTERNAL_ERROR", message: "Webhook handler error" });
  }
});
