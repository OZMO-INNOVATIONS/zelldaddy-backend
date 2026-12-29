// Edge Function: create-payment-order
// Calculates payment amount strictly server-side from platform_settings.
// Supports idempotency keys and safe retries without creating duplicate orders.

import { handlePreflight } from "../_shared/cors.ts";
import { errorResponse, logStructured, okResponse } from "../_shared/response.ts";
import { createServiceClient, requireAuthUser } from "../_shared/supabase.ts";
import { createRazorpayOrder } from "../_shared/razorpay.ts";
import { isUuid, nonEmptyString } from "../_shared/validation.ts";

type Purpose = "listing_fee" | "listing_boost";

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
    if (!body || typeof body !== "object") {
      return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "Invalid JSON body" });
    }

    const purpose = body.purpose as Purpose;
    const listingId = body.listing_id;
    const idempotencyKey = nonEmptyString(
      req.headers.get("x-idempotency-key") ?? body.idempotency_key,
      128,
    ) ?? `${auth.user.id}:${purpose}:${listingId}`;

    if (purpose !== "listing_fee" && purpose !== "listing_boost") {
      return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "Invalid payment purpose" });
    }
    if (!isUuid(listingId)) {
      return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "Valid listing_id is required" });
    }

    const serviceClient = createServiceClient();

    // Verify listing ownership and eligibility
    const { data: listing, error: listingErr } = await serviceClient
      .from("listings")
      .select("id, seller_id, status, title")
      .eq("id", listingId)
      .maybeSingle();

    if (listingErr || !listing) {
      return errorResponse(req, 404, { code: "NOT_FOUND", message: "Listing not found" });
    }
    if (listing.seller_id !== auth.user.id) {
      return errorResponse(req, 403, { code: "FORBIDDEN", message: "You do not own this listing" });
    }
    if (purpose === "listing_fee" && listing.status !== "pending_payment") {
      return errorResponse(req, 409, {
        code: "INVALID_STATE",
        message: "Listing does not require a listing fee payment",
      });
    }
    if (purpose === "listing_boost" && listing.status !== "active") {
      return errorResponse(req, 409, {
        code: "INVALID_STATE",
        message: "Only active listings can be boosted",
      });
    }

    // Check existing idempotent order
    const { data: existingOrder } = await serviceClient
      .from("payment_orders")
      .select("*")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (existingOrder && existingOrder.status === "created" && existingOrder.razorpay_order_id) {
      return okResponse(req, {
        order_id: existingOrder.id,
        razorpay_order_id: existingOrder.razorpay_order_id,
        razorpay_key_id: Deno.env.get("RAZORPAY_KEY_ID"),
        amount_paise: existingOrder.amount_paise,
        currency: existingOrder.currency,
        purpose: existingOrder.purpose,
        receipt_ref: existingOrder.receipt_ref,
        reused: true,
      });
    }

    if (existingOrder && existingOrder.status === "success") {
      return errorResponse(req, 409, {
        code: "ALREADY_PAID",
        message: "This order has already been paid",
      });
    }

    // Read authoritative fee from platform_settings (NEVER trust client amount)
    const settingKey = purpose === "listing_fee" ? "listing_fee_paise" : "boost_fee_paise";
    const fallbackPaise = purpose === "listing_fee" ? 100 : 1900;
    const { data: settingRow } = await serviceClient
      .from("platform_settings")
      .select("value")
      .eq("key", settingKey)
      .maybeSingle();

    const parsedValue = settingRow?.value != null ? Number(settingRow.value) : fallbackPaise;
    const amountPaise = Number.isInteger(parsedValue) && parsedValue > 0 ? parsedValue : fallbackPaise;

    const receiptRef = `ZD-${purpose === "listing_fee" ? "LF" : "BS"}-${crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;

    const rzpOrder = await createRazorpayOrder({
      amountPaise,
      currency: "INR",
      receipt: receiptRef,
      notes: {
        zelldaddy_user_id: auth.user.id,
        listing_id: listingId,
        purpose,
      },
    });

    const { data: orderRow, error: insertErr } = await serviceClient
      .from("payment_orders")
      .insert({
        receipt_ref: receiptRef,
        user_id: auth.user.id,
        listing_id: listingId,
        purpose,
        amount_paise: amountPaise,
        currency: "INR",
        razorpay_order_id: rzpOrder.id,
        status: "created",
        idempotency_key: idempotencyKey,
        metadata: { listing_title: listing.title },
      })
      .select()
      .single();

    if (insertErr) {
      logStructured("error", "payment_order_insert_failed", { error: insertErr.message });
      return errorResponse(req, 500, { code: "DB_ERROR", message: "Could not save payment order" });
    }

    logStructured("info", "payment_order_created", {
      order_id: orderRow.id,
      razorpay_order_id: rzpOrder.id,
      purpose,
      amount_paise: amountPaise,
      user_id: auth.user.id,
    });

    return okResponse(req, {
      order_id: orderRow.id,
      razorpay_order_id: rzpOrder.id,
      razorpay_key_id: Deno.env.get("RAZORPAY_KEY_ID"),
      amount_paise: amountPaise,
      currency: "INR",
      purpose,
      receipt_ref: receiptRef,
      reused: false,
    }, {}, 201);
  } catch (err) {
    logStructured("error", "create_payment_order_error", { error: String(err) });
    return errorResponse(req, 500, {
      code: "INTERNAL_ERROR",
      message: "Unable to initiate payment order at this time",
    });
  }
});
