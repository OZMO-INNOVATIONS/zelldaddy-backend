// Edge Function: delete-account
// Soft-deactivates profile, pauses active listings, removes device tokens,
// logs audit event, and schedules auth user deletion via Supabase Admin API.

import { handlePreflight } from "../_shared/cors.ts";
import { errorResponse, logStructured, okResponse } from "../_shared/response.ts";
import { createServiceClient, requireAuthUser } from "../_shared/supabase.ts";

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  if (req.method !== "DELETE" && req.method !== "POST") {
    return errorResponse(req, 405, { code: "METHOD_NOT_ALLOWED", message: "Only DELETE or POST is allowed" });
  }

  try {
    const auth = await requireAuthUser(req);
    if (!auth) {
      return errorResponse(req, 401, { code: "UNAUTHORIZED", message: "Authentication required" });
    }

    const serviceClient = createServiceClient();
    const userId = auth.user.id;

    // Deactivate push tokens
    await serviceClient.from("user_devices").update({ is_active: false }).eq("user_id", userId);

    // Pause active listings so they disappear from discovery
    await serviceClient
      .from("listings")
      .update({ status: "removed", rejection_reason: "Seller account deleted" })
      .eq("seller_id", userId)
      .in("status", ["active", "paused", "pending_payment", "draft"]);

    // Anonymize profile before deleting auth user
    await serviceClient
      .from("profiles")
      .update({
        account_status: "deleted",
        full_name: "Deleted User",
        phone: null,
        email: null,
        avatar_url: null,
      })
      .eq("id", userId);

    await serviceClient.from("audit_logs").insert({
      actor_id: userId,
      actor_role: "user",
      action: "account.delete_requested",
      resource_type: "user",
      resource_id: userId,
    });

    const { error: delErr } = await serviceClient.auth.admin.deleteUser(userId);
    if (delErr) {
      logStructured("error", "auth_delete_user_failed", { user_id: userId, error: delErr.message });
      return errorResponse(req, 500, { code: "DELETE_FAILED", message: "Could not complete account deletion" });
    }

    logStructured("info", "account_deleted", { user_id: userId });
    return okResponse(req, { deleted: true });
  } catch (err) {
    logStructured("error", "delete_account_error", { error: String(err) });
    return errorResponse(req, 500, { code: "INTERNAL_ERROR", message: "Account deletion error" });
  }
});
