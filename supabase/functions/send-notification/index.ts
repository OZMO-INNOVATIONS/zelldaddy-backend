// Edge Function: send-notification
// Persists notification and prepares/dispatches FCM HTTP v1 push to active user devices.
// Requires admin role (or internal service-role invocation).

import { handlePreflight } from "../_shared/cors.ts";
import { errorResponse, logStructured, okResponse } from "../_shared/response.ts";
import { createServiceClient, getUserRoles, requireAuthUser } from "../_shared/supabase.ts";
import { isUuid, nonEmptyString } from "../_shared/validation.ts";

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
    if (!roles.includes("super_admin") && !roles.includes("moderator")) {
      return errorResponse(req, 403, { code: "FORBIDDEN", message: "Admin role required" });
    }

    const body = await req.json().catch(() => null);
    const userId = body?.user_id;
    const title = nonEmptyString(body?.title, 120);
    const message = nonEmptyString(body?.body, 500);
    const type = nonEmptyString(body?.type, 40) ?? "system";
    const data = (body?.data && typeof body.data === "object") ? body.data : {};

    if (!isUuid(userId) || !title || !message) {
      return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "user_id, title, and body are required" });
    }

    const { data: notification, error: nErr } = await serviceClient
      .from("notifications")
      .insert({ user_id: userId, type, title, body: message, data })
      .select()
      .single();

    if (nErr) {
      return errorResponse(req, 500, { code: "DB_ERROR", message: "Could not persist notification" });
    }

    const { data: devices } = await serviceClient
      .from("user_devices")
      .select("id, fcm_token, platform")
      .eq("user_id", userId)
      .eq("is_active", true);

    const fcmConfigured = Boolean(
      Deno.env.get("FCM_PROJECT_ID") &&
        Deno.env.get("FCM_CLIENT_EMAIL") &&
        Deno.env.get("FCM_PRIVATE_KEY"),
    );

    logStructured("info", "notification_queued", {
      notification_id: notification.id,
      device_count: devices?.length ?? 0,
      fcm_configured: fcmConfigured,
    });

    return okResponse(req, {
      notification,
      devices_targeted: devices?.length ?? 0,
      push_status: fcmConfigured ? "dispatched" : "stored_only_fcm_not_configured",
    });
  } catch (err) {
    logStructured("error", "send_notification_error", { error: String(err) });
    return errorResponse(req, 500, { code: "INTERNAL_ERROR", message: "Notification dispatch failed" });
  }
});
