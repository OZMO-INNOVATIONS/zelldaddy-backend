// Edge Function: verify-payment
// Verifies Razorpay checkout HMAC-SHA256 signature server-side and atomically
// settles the order via public.settle_verified_payment RPC.

import { handlePreflight } from "../_shared/cors.ts";
import { errorResponse, logStructured, okResponse } from "../_shared/response.ts";
import { createServiceClient, requireAuthUser } from "../_shared/supabase.ts";
import { verifyCheckoutSignature } from "../_shared/razorpay.ts";
import { nonEmptyString } from "../_shared/validation.ts";

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return errorResponse(req, 405, { code: "METHOD_NOT_ALLOWED", message: "Only POST is allowed" });
  }

  try {
    const auth = await requireAuthUser(req);
    if (!auth) {
      return errorResponse(req, 401, { code: "UNAUTHORIZED", message: "Valid authentication token required" });
    }

    const body = await req.json().catch(() => null);
    const razorpayOrderId = nonEmptyString(body?.razorpay_order_id, 128);
    const razorpayPaymentId = nonEmptyString(body?.razorpay_payment_id, 128);
    const razorpaySignature = nonEmptyString(body?.razorpay_signature, 256);

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return errorResponse(req, 400, {
        code: "VALIDATION_ERROR",
        message: "razorpay_order_id, razorpay_payment_id, and razorpay_signature are required",
      });
    }

    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
    if (!keySecret) {
      return errorResponse(req, 500, { code: "CONFIG_ERROR", message: "Payment verification not configured" });
    }

    const serviceClient = createServiceClient();

    // Ensure order belongs to authenticated user
    const { data: order, error: orderErr } = await serviceClient
      .from("payment_orders")
      .select("id, user_id, status")
      .eq("razorpay_order_id", razorpayOrderId)
      .maybeSingle();

    if (orderErr || !order) {
      return errorResponse(req, 404, { code: "NOT_FOUND", message: "Payment order not found" });
    }
    if (order.user_id !== auth.user.id) {
      return errorResponse(req, 403, { code: "FORBIDDEN", message: "Order does not belong to current user" });
    }

    const isValid = await verifyCheckoutSignature(
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      keySecret,
    );

    if (!isValid) {
      logStructured("warn", "invalid_razorpay_signature", {
        razorpay_order_id: razorpayOrderId,
        user_id: auth.user.id,
      });
      return errorResponse(req, 400, {
        code: "INVALID_SIGNATURE",
        message: "Payment signature verification failed",
      });
    }

    const { data: settled, error: settleErr } = await serviceClient.rpc("settle_verified_payment", {
      p_razorpay_order_id: razorpayOrderId,
      p_razorpay_payment_id: razorpayPaymentId,
      p_method: typeof body?.method === "string" ? body.method.slice(0, 40) : null,
      p_gateway_metadata: { source: "checkout_verify" },
    });

    if (settleErr) {
      logStructured("error", "settle_payment_rpc_error", { error: settleErr.message });
      return errorResponse(req, 500, { code: "SETTLEMENT_FAILED", message: "Failed to finalize payment" });
    }

    logStructured("info", "payment_verified_and_settled", {
      razorpay_order_id: razorpayOrderId,
      razorpay_payment_id: razorpayPaymentId,
      user_id: auth.user.id,
    });

    return okResponse(req, settled);
  } catch (err) {
    logStructured("error", "verify_payment_error", { error: String(err) });
    return errorResponse(req, 500, { code: "INTERNAL_ERROR", message: "Payment verification error" });
  }
});
