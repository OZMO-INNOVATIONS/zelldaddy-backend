// Edge Function: process-refund (finance / super_admin only)
// Initiates a Razorpay refund and records it with full audit logging.

import { handlePreflight } from "../_shared/cors.ts";
import { errorResponse, logStructured, okResponse } from "../_shared/response.ts";
import { createServiceClient, getUserRoles, requireAuthUser } from "../_shared/supabase.ts";
import { isUuid, nonEmptyString, positiveInt } from "../_shared/validation.ts";

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return errorResponse(req, 405, { code: "METHOD_NOT_ALLOWED", message: "Only POST is allowed" });
  }

  try {
    const auth = await requireAuthUser(req);
    if (!auth) {
      return errorResponse(req, 401, { code: "UNAUTHORIZED", message: "Authentication required" });
    }

    const serviceClient = createServiceClient();
    const roles = await getUserRoles(serviceClient, auth.user.id);
    if (!roles.includes("super_admin") && !roles.includes("finance")) {
      return errorResponse(req, 403, { code: "FORBIDDEN", message: "Finance or super_admin role required" });
    }

    const body = await req.json().catch(() => null);
    const paymentId = body?.payment_id;
    const reason = nonEmptyString(body?.reason, 300);
    const requestedAmount = body?.amount_paise != null ? positiveInt(body.amount_paise) : null;

    if (!isUuid(paymentId) || !reason) {
      return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "payment_id and reason are required" });
    }

    const { data: payment, error: pErr } = await serviceClient
      .from("payments")
      .select("*")
      .eq("id", paymentId)
      .maybeSingle();

    if (pErr || !payment) {
      return errorResponse(req, 404, { code: "NOT_FOUND", message: "Payment not found" });
    }
    if (payment.status !== "success" || !payment.razorpay_payment_id) {
      return errorResponse(req, 409, { code: "INVALID_STATE", message: "Only successful payments can be refunded" });
    }

    const amountPaise = requestedAmount ?? payment.amount_paise;
    if (amountPaise > payment.amount_paise) {
      return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "Refund exceeds original payment amount" });
    }

    const keyId = Deno.env.get("RAZORPAY_KEY_ID");
    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
    if (!keyId || !keySecret) {
      return errorResponse(req, 500, { code: "CONFIG_ERROR", message: "Razorpay credentials not configured" });
    }

    const resp = await fetch(`https://api.razorpay.com/v1/payments/${payment.razorpay_payment_id}/refund`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amount: amountPaise, notes: { reason, admin_id: auth.user.id } }),
    });

    const rzpRefund = await resp.json();
    if (!resp.ok) {
      logStructured("error", "razorpay_refund_failed", { status: resp.status, payment_id: paymentId });
      return errorResponse(req, 502, { code: "GATEWAY_ERROR", message: "Refund request failed at gateway" });
    }

    const { data: refundRow } = await serviceClient
      .from("refunds")
      .insert({
        payment_id: payment.id,
        razorpay_refund_id: rzpRefund.id,
        amount_paise: amountPaise,
        reason,
        status: "processed",
        initiated_by: auth.user.id,
        gateway_metadata: { status: rzpRefund.status },
      })
      .select()
      .single();

    await serviceClient.from("payments").update({ status: "refunded" }).eq("id", payment.id);
    await serviceClient.from("audit_logs").insert({
      actor_id: auth.user.id,
      actor_role: roles.includes("super_admin") ? "super_admin" : "finance",
      action: "payment.refund",
      resource_type: "payment",
      resource_id: payment.id,
      new_values: { amount_paise: amountPaise, reason, razorpay_refund_id: rzpRefund.id },
    });

    return okResponse(req, refundRow);
  } catch (err) {
    logStructured("error", "process_refund_error", { error: String(err) });
    return errorResponse(req, 500, { code: "INTERNAL_ERROR", message: "Refund processing error" });
  }
});
