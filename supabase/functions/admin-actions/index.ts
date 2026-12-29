// Edge Function: admin-actions
// Privileged Super Admin / Moderator operations with immutable audit logging.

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
    const isSuperAdmin = roles.includes("super_admin");
    const isModerator = roles.includes("moderator") || isSuperAdmin;

    if (!isModerator) {
      return errorResponse(req, 403, { code: "FORBIDDEN", message: "Admin or moderator role required" });
    }

    const body = await req.json().catch(() => null);
    const action = nonEmptyString(body?.action, 60);
    const targetId = body?.target_id;
    const reason = nonEmptyString(body?.reason, 500) ?? "Admin moderation action";

    if (!action || !isUuid(targetId)) {
      return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "action and target_id (uuid) required" });
    }

    if (action === "moderate_listing") {
      const targetStatus = nonEmptyString(body?.status, 30);
      if (!targetStatus || !["active", "removed", "paused", "pending_review"].includes(targetStatus)) {
        return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "Invalid target listing status" });
      }

      const { data: before } = await serviceClient.from("listings").select("status, seller_id").eq("id", targetId).maybeSingle();
      if (!before) return errorResponse(req, 404, { code: "NOT_FOUND", message: "Listing not found" });

      await serviceClient
        .from("listings")
        .update({
          status: targetStatus,
          rejection_reason: targetStatus === "removed" ? reason : null,
          published_at: targetStatus === "active" ? new Date().toISOString() : undefined,
        })
        .eq("id", targetId);

      await serviceClient.from("listing_status_history").insert({
        listing_id: targetId,
        from_status: before.status,
        to_status: targetStatus,
        changed_by: auth.user.id,
        reason,
      });

      await serviceClient.from("moderation_actions").insert({
        admin_id: auth.user.id,
        target_type: "listing",
        target_id: targetId,
        action: `status:${targetStatus}`,
        reason,
      });

      await serviceClient.from("audit_logs").insert({
        actor_id: auth.user.id,
        actor_role: isSuperAdmin ? "super_admin" : "moderator",
        action: "listing.moderate",
        resource_type: "listing",
        resource_id: targetId,
        old_values: { status: before.status },
        new_values: { status: targetStatus, reason },
      });

      return okResponse(req, { listing_id: targetId, status: targetStatus });
    }

    if (action === "set_user_status") {
      const targetStatus = nonEmptyString(body?.status, 30);
      if (!targetStatus || !["active", "suspended", "banned"].includes(targetStatus)) {
        return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: "Invalid account status" });
      }
      if (targetStatus === "banned" && !isSuperAdmin) {
        return errorResponse(req, 403, { code: "FORBIDDEN", message: "Only super_admin can permanently ban users" });
      }

      const { data: before } = await serviceClient.from("profiles").select("account_status").eq("id", targetId).maybeSingle();
      if (!before) return errorResponse(req, 404, { code: "NOT_FOUND", message: "User not found" });

      await serviceClient.from("profiles").update({ account_status: targetStatus }).eq("id", targetId);
      await serviceClient.from("moderation_actions").insert({
        admin_id: auth.user.id,
        target_type: "user",
        target_id: targetId,
        action: `account_status:${targetStatus}`,
        reason,
      });
      await serviceClient.from("audit_logs").insert({
        actor_id: auth.user.id,
        actor_role: isSuperAdmin ? "super_admin" : "moderator",
        action: "user.status_change",
        resource_type: "user",
        resource_id: targetId,
        old_values: { account_status: before.account_status },
        new_values: { account_status: targetStatus, reason },
      });

      return okResponse(req, { user_id: targetId, account_status: targetStatus });
    }

    if (action === "verify_business") {
      const verified = Boolean(body?.is_verified);
      const isBusiness = body?.is_business != null ? Boolean(body.is_business) : true;
      await serviceClient
        .from("profiles")
        .update({ is_verified: verified, is_business: isBusiness })
        .eq("id", targetId);

      await serviceClient.from("audit_logs").insert({
        actor_id: auth.user.id,
        actor_role: isSuperAdmin ? "super_admin" : "moderator",
        action: "user.verify_business",
        resource_type: "user",
        resource_id: targetId,
        new_values: { is_verified: verified, is_business: isBusiness, reason },
      });

      return okResponse(req, { user_id: targetId, is_verified: verified, is_business: isBusiness });
    }

    return errorResponse(req, 400, { code: "VALIDATION_ERROR", message: `Unsupported admin action: ${action}` });
  } catch (err) {
    logStructured("error", "admin_actions_error", { error: String(err) });
    return errorResponse(req, 500, { code: "INTERNAL_ERROR", message: "Admin action failed" });
  }
});
