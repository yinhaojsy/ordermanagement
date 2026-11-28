import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAppSelector } from "../app/hooks";
import Badge from "../components/common/Badge";
import SectionCard from "../components/common/SectionCard";
import AlertModal from "../components/common/AlertModal";
import ConfirmModal from "../components/common/ConfirmModal";
import { ColorInput } from "../components/common/CurrencyDisplayColorFields";
import {
  useAddUserMutation,
  useDeleteUserMutation,
  useGetUsersQuery,
  useReactivateUserMutation,
  useSuspendUserMutation,
  useUpdateUserMutation,
  useGetRolesQuery,
} from "../services/api";
import { hasActionPermission } from "../utils/permissions";
import { isUserSuspended } from "../utils/users/activeUsers";

export default function UsersPage() {
  const { t } = useTranslation();
  const { data: users = [], isLoading } = useGetUsersQuery();
  const { data: roles = [] } = useGetRolesQuery();
  const [addUser, { isLoading: isSaving }] = useAddUserMutation();
  const [updateUser] = useUpdateUserMutation();
  const [deleteUser, { isLoading: isDeleting }] = useDeleteUserMutation();
  const [suspendUser, { isLoading: isSuspending }] = useSuspendUserMutation();
  const [reactivateUser, { isLoading: isReactivating }] = useReactivateUserMutation();
  const authUser = useAppSelector((s) => s.auth.user);
  const canCreateUser = hasActionPermission(authUser, "createUser");
  const canEditDeleteUser = hasActionPermission(authUser, "editDeleteUser");

  const [alertModal, setAlertModal] = useState<{ isOpen: boolean; message: string; type?: "error" | "warning" | "info" | "success" }>({
    isOpen: false,
    message: "",
    type: "error",
  });

  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    message: string;
    userId: number | null;
    action: "delete" | "suspend";
  }>({
    isOpen: false,
    message: "",
    userId: null,
    action: "delete",
  });
  const [reactivateModal, setReactivateModal] = useState<{ userId: number | null; name: string; password: string }>({
    userId: null,
    name: "",
    password: "",
  });

  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    role: "manager",
    displayBgColor: "",
    displayTextColor: "",
  });

  useEffect(() => {
    if (!reactivateModal.userId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setReactivateModal({ userId: null, name: "", password: "" });
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [reactivateModal.userId]);

  // When roles are loaded, ensure the create-user form defaults to a valid role
  useEffect(() => {
    if (!roles.length) return;
    setForm((prev) => {
      // If the current role isn't in the roles list, default to the first role
      const hasCurrent = roles.some((r) => r.name === prev.role);
      if (hasCurrent) return prev;
      return { ...prev, role: roles[0]?.name ?? prev.role };
    });
  }, [roles]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canCreateUser) return;
    if (!form.name || !form.email) return;
    await addUser(form);
    setForm({ name: "", email: "", password: "", role: "manager" });
  };

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<typeof form | null>(null);

  const startEdit = (id: number) => {
    if (!canEditDeleteUser) return;
    const current = users.find((u) => u.id === id);
    if (!current) return;
    setEditingId(id);
    setEditForm({
      name: current.name,
      email: current.email,
      password: "",
      role: current.role,
      displayBgColor: current.displayBgColor ?? "",
      displayTextColor: current.displayTextColor ?? "",
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditForm(null);
  };

  const submitEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEditDeleteUser) return;
    if (!editingId || !editForm) return;
    const payload: any = { ...editForm };
    if (!payload.password) {
      delete payload.password;
    }
    payload.displayBgColor = (payload.displayBgColor || "").trim() || null;
    payload.displayTextColor = (payload.displayTextColor || "").trim() || null;
    await updateUser({ id: editingId, data: payload });
    cancelEdit();
  };

  const handleDeleteClick = (id: number) => {
    if (!canEditDeleteUser) return;
    const user = users.find((u) => u.id === id);
    if (!user || user.id === authUser?.id) return;
    
    setConfirmModal({
      isOpen: true,
      message: t("users.confirmDelete") || `Are you sure you want to delete ${user.name}?`,
      userId: id,
      action: "delete",
    });
  };

  const handleSuspendClick = (id: number) => {
    if (!canEditDeleteUser) return;
    const user = users.find((u) => u.id === id);
    if (!user || user.id === authUser?.id) return;
    setConfirmModal({
      isOpen: true,
      message: t("users.confirmSuspend", { name: user.name }),
      userId: id,
      action: "suspend",
    });
  };

  const apiErrorMessage = (err: unknown, fallback: string) => {
    let message = "";
    if (err && typeof err === "object" && "data" in err) {
      const data = (err as { data?: unknown }).data;
      if (typeof data === "string" && data) message = data;
      else if (data && typeof data === "object" && "message" in data) {
        const raw = (data as { message?: unknown }).message;
        if (typeof raw === "string") message = raw;
      }
    }
    if (message === "You cannot suspend your own account.") return t("users.cannotSuspendSelf");
    if (message === "Cannot suspend the last active administrator.") return t("users.cannotSuspendLastAdmin");
    if (message === "A new password of at least 6 characters is required.") return t("users.passwordRequired");
    return message || fallback;
  };

  const suspend = async (id: number) => {
    if (!canEditDeleteUser) return;
    try {
      await suspendUser(id).unwrap();
      setConfirmModal({ isOpen: false, message: "", userId: null, action: "delete" });
    } catch (err) {
      setConfirmModal({ isOpen: false, message: "", userId: null, action: "delete" });
      setAlertModal({ isOpen: true, message: apiErrorMessage(err, t("users.suspendFailed")), type: "error" });
    }
  };

  const submitReactivate = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEditDeleteUser || !reactivateModal.userId) return;
    if (reactivateModal.password.length < 6) {
      setAlertModal({ isOpen: true, message: t("users.passwordRequired"), type: "error" });
      return;
    }
    try {
      await reactivateUser({ id: reactivateModal.userId, password: reactivateModal.password }).unwrap();
      setReactivateModal({ userId: null, name: "", password: "" });
    } catch (err) {
      setAlertModal({ isOpen: true, message: apiErrorMessage(err, t("users.reactivateFailed")), type: "error" });
    }
  };

  const remove = async (id: number) => {
    if (!canEditDeleteUser) return;
    try {
      await deleteUser(id).unwrap();
      setConfirmModal({ isOpen: false, message: "", userId: null, action: "delete" });
    } catch (err: any) {
      // Surface backend validation errors (e.g. foreign key constraint)
      let message = t("users.cannotDeleteReferenced");
      
      if (err?.data) {
        let errorMessage = '';
        if (typeof err.data === 'string') {
          errorMessage = err.data;
        } else if (err.data.message) {
          errorMessage = err.data.message;
        }
        
        // Check if it's the generic server error message and translate it
        if (errorMessage === "Cannot delete this item because it is referenced by other records.") {
          message = t("users.cannotDeleteReferenced");
        } else if (errorMessage === "Cannot delete user while they are assigned to existing orders.") {
          message = t("users.cannotDeleteWithOrders");
        } else if (errorMessage === "You cannot delete your own account.") {
          message = t("users.cannotDeleteSelf");
        } else if (errorMessage === "Cannot delete the last active administrator.") {
          message = t("users.cannotDeleteLastAdmin");
        } else if (errorMessage) {
          message = errorMessage;
        }
      }
      
      setConfirmModal({ isOpen: false, message: "", userId: null, action: "delete" });
      setAlertModal({ isOpen: true, message, type: "error" });
    }
  };

  return (
    <div className="space-y-6">
      <SectionCard
        title={t("users.title")}
           // 我 REMOVED DESCRIPTION UNDER THE TITLE BEING DISPLAYED
        // description={t("users.description")}
        actions={isLoading ? t("common.loading") : `${users.length} ${t("users.users")}`}
      >
        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600">
                <th className="w-1/4 py-2">{t("users.name")}</th>
                <th className="w-1/4 py-2">{t("users.email")}</th>
                <th className="w-1/4 py-2">{t("users.role")}</th>
                <th className="w-1/4 py-2">{t("users.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id} className="border-b border-slate-100">
                  <td className="w-1/4 py-2 font-semibold" title={user.name}>
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate">
                        {user.displayBgColor ? (
                          <span
                            className="inline-block rounded-md px-2 py-0.5"
                            style={{ backgroundColor: user.displayBgColor, color: user.displayTextColor || "#ffffff", fontWeight: 700 }}
                          >
                            {user.name}
                          </span>
                        ) : user.name}
                      </span>
                      {isUserSuspended(user) ? (
                        <Badge tone="rose">{t("users.accountSuspended")}</Badge>
                      ) : null}
                    </div>
                  </td>
                  <td className="w-1/4 py-2 truncate" title={user.email || undefined}>
                    {user.email}
                  </td>
                  <td className="w-1/4 py-2 truncate" title={user.role || undefined}>
                    <Badge tone="slate">{user.role}</Badge>
                  </td>
                  <td className="w-1/4 py-2">
                    {canEditDeleteUser ? (
                      <div className="flex flex-wrap gap-x-2 gap-y-1 text-sm font-semibold">
                        <button
                          className="text-amber-600 hover:text-amber-700"
                          onClick={() => startEdit(user.id)}
                        >
                          {t("common.edit")}
                        </button>
                        {user.id !== authUser?.id ? (
                          isUserSuspended(user) ? (
                            <button
                              className="text-emerald-700 hover:text-emerald-800"
                              onClick={() => setReactivateModal({ userId: user.id, name: user.name, password: "" })}
                              disabled={isReactivating}
                            >
                              {t("users.reactivate")}
                            </button>
                          ) : (
                            <button
                              className="text-slate-600 hover:text-slate-800"
                              onClick={() => handleSuspendClick(user.id)}
                              disabled={isSuspending}
                            >
                              {t("users.suspend")}
                            </button>
                          )
                        ) : null}
                        {user.id !== authUser?.id ? (
                          <button
                            className="text-rose-600 hover:text-rose-700"
                            onClick={() => handleDeleteClick(user.id)}
                            disabled={isDeleting}
                          >
                            {t("common.delete")}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-sm text-slate-400">-</span>
                    )}
                  </td>
                </tr>
              ))}
              {!users.length && (
                <tr>
                  <td className="py-4 text-sm text-slate-500" colSpan={4}>
                    {t("users.noUsers")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </SectionCard>

      {editingId && editForm && canEditDeleteUser && (
        <SectionCard
          title={t("users.editTitle")}
          actions={<button onClick={cancelEdit} className="text-sm text-slate-600">{t("common.cancel")}</button>}
        >
          <form className="grid gap-3 md:grid-cols-3" onSubmit={submitEdit}>
            <input
              className="rounded-lg border border-slate-200 px-3 py-2"
              placeholder={t("users.namePlaceholder")}
              value={editForm.name}
              onChange={(e) => setEditForm((p) => (p ? { ...p, name: e.target.value } : p))}
              required
            />
            <input
              className="rounded-lg border border-slate-200 px-3 py-2"
              placeholder={t("users.emailPlaceholder")}
              type="email"
              value={editForm.email}
              onChange={(e) => setEditForm((p) => (p ? { ...p, email: e.target.value } : p))}
              required
            />
            <select
              className="rounded-lg border border-slate-200 px-3 py-2"
              value={editForm.role}
              onChange={(e) => setEditForm((p) => (p ? { ...p, role: e.target.value } : p))}
            >
              {roles.length
                ? roles.map((role) => (
                    <option key={role.id} value={role.name}>
                      {role.displayName}
                    </option>
                  ))
                : (
                    <>
                      <option value="admin">{t("users.admin")}</option>
                      <option value="manager">{t("users.manager")}</option>
                      <option value="viewer">{t("users.viewer")}</option>
                    </>
                  )}
            </select>
            <input
              className="rounded-lg border border-slate-200 px-3 py-2"
              placeholder={t("users.passwordPlaceholder") ?? "Password (leave blank to keep current)"}
              type="password"
              value={editForm.password}
              onChange={(e) => setEditForm((p) => (p ? { ...p, password: e.target.value } : p))}
            />
            <fieldset className="col-span-full rounded-lg border border-slate-200 p-4">
              <legend className="px-1 text-sm font-semibold text-slate-800">{t("users.nameDisplayTitle") || "Name Display"}</legend>
              <p className="mb-3 text-xs text-slate-500">{t("users.nameDisplayHint") || "Optionally style this user's name with a background and text color in tables."}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <ColorInput
                  label={t("accounts.displayBgColor") || "Background Color"}
                  value={editForm.displayBgColor || ""}
                  placeholder="#1e3a8a"
                  onChange={(v) => setEditForm((p) => (p ? { ...p, displayBgColor: v } : p))}
                />
                <ColorInput
                  label={t("accounts.displayTextColor") || "Text Color"}
                  value={editForm.displayTextColor || ""}
                  placeholder="#ffffff"
                  onChange={(v) => setEditForm((p) => (p ? { ...p, displayTextColor: v } : p))}
                />
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {(editForm.displayBgColor || "").trim() ? (
                  <>
                    <span className="text-xs font-medium text-slate-600">{t("common.preview") || "Preview"}:</span>
                    <span
                      className="inline-block rounded-md px-2 py-0.5 text-sm font-semibold"
                      style={{ backgroundColor: editForm.displayBgColor!, color: editForm.displayTextColor || "#ffffff" }}
                    >
                      {editForm.name}
                    </span>
                  </>
                ) : (
                  <p className="text-xs text-slate-500">{t("users.nameDisplayPreviewDefault") || "No custom styling."}</p>
                )}
                <button
                  type="button"
                  onClick={() => setEditForm((p) => (p ? { ...p, displayBgColor: "", displayTextColor: "" } : p))}
                  className="text-sm font-semibold text-slate-600 hover:text-slate-800"
                >
                  {t("accounts.clearDisplayColors") || "Clear colors"}
                </button>
              </div>
            </fieldset>
            <button
              type="submit"
              className="col-span-full rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-amber-700"
            >
              {t("users.updateUser")}
            </button>
          </form>
        </SectionCard>
      )}

      {canCreateUser && (
        <SectionCard title={t("users.addTitle")}>
          <form className="grid gap-3 md:grid-cols-3" onSubmit={handleSubmit}>
            <input
              className="rounded-lg border border-slate-200 px-3 py-2"
              placeholder={t("users.namePlaceholder")}
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              required
            />
            <input
              className="rounded-lg border border-slate-200 px-3 py-2"
              placeholder={t("users.emailPlaceholder")}
              type="email"
              value={form.email}
              onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
              required
            />
            <select
              className="rounded-lg border border-slate-200 px-3 py-2"
              value={form.role}
              onChange={(e) => setForm((p) => ({ ...p, role: e.target.value }))}
            >
              {roles.length
                ? roles.map((role) => (
                    <option key={role.id} value={role.name}>
                      {role.displayName}
                    </option>
                  ))
                : (
                    <>
                      <option value="admin">{t("users.admin")}</option>
                      <option value="manager">{t("users.manager")}</option>
                      <option value="viewer">{t("users.viewer")}</option>
                    </>
                  )}
            </select>
            <input
              className="rounded-lg border border-slate-200 px-3 py-2"
              placeholder={t("users.passwordPlaceholder") ?? "Password"}
              type="password"
              value={form.password}
              onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
              required
            />
            <button
              type="submit"
              disabled={isSaving}
              className="col-span-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-blue-700 disabled:opacity-60"
            >
              {isSaving ? t("common.saving") : t("users.saveUser")}
            </button>
          </form>
        </SectionCard>
      )}

      <AlertModal
        isOpen={alertModal.isOpen}
        message={alertModal.message}
        type={alertModal.type || "error"}
        onClose={() => setAlertModal({ isOpen: false, message: "", type: "error" })}
      />

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        message={confirmModal.message}
        onConfirm={() => {
          if (!confirmModal.userId) return;
          if (confirmModal.action === "suspend") {
            void suspend(confirmModal.userId);
            return;
          }
          void remove(confirmModal.userId);
        }}
        onCancel={() => setConfirmModal({ isOpen: false, message: "", userId: null, action: "delete" })}
        confirmText={confirmModal.action === "suspend" ? t("users.suspend") : t("common.delete")}
        cancelText={t("common.cancel")}
        type="warning"
      />

      {reactivateModal.userId ? (
        <div
          className="fixed top-0 left-0 right-0 bottom-0 z-[9999] flex h-full w-full items-center justify-center bg-black bg-opacity-50"
          onClick={() => setReactivateModal({ userId: null, name: "", password: "" })}
        >
          <form
            className="relative mx-4 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-lg"
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitReactivate}
          >
            <h2 className="text-lg font-semibold text-slate-900">{t("users.reactivateTitle")}</h2>
            <p className="mt-2 text-sm text-slate-600">{t("users.reactivateHint", { name: reactivateModal.name })}</p>
            <input
              className="mt-4 w-full rounded-lg border border-slate-200 px-3 py-2"
              type="password"
              placeholder={t("users.reactivatePassword")}
              value={reactivateModal.password}
              onChange={(e) => setReactivateModal((prev) => ({ ...prev, password: e.target.value }))}
              autoFocus
              required
              minLength={6}
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100"
                onClick={() => setReactivateModal({ userId: null, name: "", password: "" })}
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={isReactivating}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {t("users.reactivate")}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}


