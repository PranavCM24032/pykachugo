import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  AdminAccountRecord,
  adminDeleteAdmin,
  adminListAdmins,
  adminUpsertAdmin,
} from '../../services/gameBackend';

interface AdminAccountsPanelProps {
  adminEmail: string;
  adminKey: string;
  onSelfPasswordChanged: (newPassword: string) => Promise<void> | void;
}

export const AdminAccountsPanel: React.FC<AdminAccountsPanelProps> = ({
  adminEmail,
  adminKey,
  onSelfPasswordChanged,
}) => {
  const normalizedSelf = adminEmail.trim().toLowerCase();

  const [admins, setAdmins] = useState<AdminAccountRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Create new admin form
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [newAdminConfirm, setNewAdminConfirm] = useState('');
  const [showNewAdminPass, setShowNewAdminPass] = useState(false);

  // Inline password reset for an existing admin
  const [resetAdminEmail, setResetAdminEmail] = useState<string | null>(null);
  const [resetAdminPassword, setResetAdminPassword] = useState('');
  const [showResetAdminPass, setShowResetAdminPass] = useState(false);

  // Two-click delete confirm
  const [confirmDeleteEmail, setConfirmDeleteEmail] = useState<string | null>(null);

  const loadAdmins = useCallback(async () => {
    setLoading(true);
    try {
      const list = await adminListAdmins(adminKey);
      setAdmins(list);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to load admin accounts.',
      });
    } finally {
      setLoading(false);
    }
  }, [adminKey]);

  useEffect(() => {
    void loadAdmins();
  }, [loadAdmins]);

  const handleCreateAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const email = newAdminEmail.trim().toLowerCase();
    const pass = newAdminPassword.trim();
    const confirm = newAdminConfirm.trim();
    if (!email || !pass) {
      setBanner({ type: 'error', message: 'Admin email and password are required.' });
      return;
    }
    if (pass.length < 6) {
      setBanner({ type: 'error', message: 'Admin password must be at least 6 characters.' });
      return;
    }
    if (pass !== confirm) {
      setBanner({ type: 'error', message: 'Passwords do not match.' });
      return;
    }
    setBusy(true);
    try {
      const res = await adminUpsertAdmin(email, pass, adminKey);
      if (res.updatedSelf) {
        await onSelfPasswordChanged(pass);
      }
      setNewAdminEmail('');
      setNewAdminPassword('');
      setNewAdminConfirm('');
      await loadAdmins();
      setBanner({
        type: 'success',
        message: res.created
          ? `Created admin account ${res.email}.`
          : `Updated password for admin ${res.email}.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save admin account.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetAdminEmail) return;
    setBanner(null);
    const pass = resetAdminPassword.trim();
    if (pass.length < 6) {
      setBanner({ type: 'error', message: 'Password must be at least 6 characters.' });
      return;
    }
    setBusy(true);
    try {
      const res = await adminUpsertAdmin(resetAdminEmail, pass, adminKey);
      if (res.updatedSelf) {
        await onSelfPasswordChanged(pass);
      }
      setResetAdminEmail(null);
      setResetAdminPassword('');
      setShowResetAdminPass(false);
      await loadAdmins();
      setBanner({
        type: 'success',
        message: res.updatedSelf
          ? 'Your admin password was updated. Active session kept signed in.'
          : `Password updated for ${res.email}.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update admin password.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAdmin = async (email: string) => {
    if (confirmDeleteEmail !== email) {
      setConfirmDeleteEmail(email);
      return;
    }
    setBanner(null);
    setBusy(true);
    try {
      await adminDeleteAdmin(email, adminKey);
      setConfirmDeleteEmail(null);
      await loadAdmins();
      setBanner({ type: 'success', message: `Removed admin ${email}.` });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to delete admin account.',
      });
    } finally {
      setBusy(false);
    }
  };

  const formatUpdated = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="space-y-6">
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            )}
            <span className="break-words">{banner.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 p-1 rounded hover:bg-white/10 cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Create Admin Account Card */}
      <form
        onSubmit={handleCreateAdmin}
        className="rounded-xl border border-slate-800/80 bg-[#0E1420] p-5 space-y-4 max-w-2xl"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
            <UserPlus className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">Create Admin Account</h3>
            <p className="text-[11px] text-slate-400">
              Add a new organizer or overwrite an existing admin&apos;s password (bcrypt hashed).
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label
              htmlFor="newAdminEmailInput"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Admin Email *
            </label>
            <input
              id="newAdminEmailInput"
              type="email"
              value={newAdminEmail}
              onChange={(e) => setNewAdminEmail(e.target.value)}
              placeholder="organizer@example.com"
              autoComplete="off"
              required
              className="w-full h-10 bg-[#090D16] border border-slate-800 rounded-lg px-3 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="newAdminPassInput"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Password * (min 6)
              </label>
              <div className="relative">
                <input
                  id="newAdminPassInput"
                  type={showNewAdminPass ? 'text' : 'password'}
                  value={newAdminPassword}
                  onChange={(e) => setNewAdminPassword(e.target.value)}
                  placeholder="Enter password"
                  autoComplete="new-password"
                  minLength={6}
                  maxLength={128}
                  required
                  className="w-full h-10 bg-[#090D16] border border-slate-800 rounded-lg pl-3 pr-9 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowNewAdminPass((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  aria-label={showNewAdminPass ? 'Hide password' : 'Show password'}
                >
                  {showNewAdminPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="newAdminConfirmInput"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Confirm Password *
              </label>
              <input
                id="newAdminConfirmInput"
                type={showNewAdminPass ? 'text' : 'password'}
                value={newAdminConfirm}
                onChange={(e) => setNewAdminConfirm(e.target.value)}
                placeholder="Re-enter password"
                autoComplete="new-password"
                minLength={6}
                maxLength={128}
                required
                className="w-full h-10 bg-[#090D16] border border-slate-800 rounded-lg px-3 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
        >
          <UserPlus className="w-3.5 h-3.5" />
          <span>{busy ? 'Saving...' : 'Save Admin'}</span>
        </button>
      </form>

      {/* Existing Admins Table */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800/80">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-indigo-400" />
            <h3 className="text-sm font-semibold text-white">
              Admin Accounts ({admins.length})
            </h3>
          </div>
          <button
            type="button"
            disabled={loading || busy}
            onClick={() => void loadAdmins()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-xs text-slate-400">Loading admin accounts...</div>
          ) : admins.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              No admin accounts found.
            </div>
          ) : (
            <table className="w-full text-left border-collapse min-w-[560px]">
              <thead>
                <tr className="border-b border-slate-800/80 bg-slate-900/40 text-xs font-medium text-slate-400">
                  <th className="py-2.5 px-5">Admin Email</th>
                  <th className="py-2.5 px-4 w-36">Protection</th>
                  <th className="py-2.5 px-4 w-40">Updated</th>
                  <th className="py-2.5 px-5 text-right w-56">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs">
                {admins.map((row) => {
                  const isSelf = row.email === normalizedSelf;
                  const isResetting = resetAdminEmail === row.email;
                  return (
                    <React.Fragment key={row.email}>
                      <tr className="hover:bg-slate-800/30 transition-colors">
                        <td className="py-3 px-5 font-mono text-white">
                          <span>{row.email}</span>
                          {isSelf && (
                            <span className="ml-2 text-[10px] font-sans font-medium uppercase tracking-wider text-indigo-300 bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 rounded">
                              You
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`text-[11px] font-medium ${
                              row.hasHash ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          >
                            {row.hasHash ? 'Bcrypt hashed' : 'Legacy'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-400 font-mono text-[11px]">
                          {formatUpdated(row.updatedAt)}
                        </td>
                        <td className="py-3 px-5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (isResetting) {
                                  setResetAdminEmail(null);
                                  setResetAdminPassword('');
                                } else {
                                  setResetAdminEmail(row.email);
                                  setResetAdminPassword('');
                                  setShowResetAdminPass(false);
                                }
                              }}
                              className="px-2.5 py-1.5 rounded-md bg-slate-800/80 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <KeyRound className="w-3 h-3" />
                              <span>{isResetting ? 'Cancel' : 'Set Password'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy || isSelf || admins.length <= 1}
                              onClick={() => void handleDeleteAdmin(row.email)}
                              title={
                                isSelf
                                  ? 'Cannot delete active session account'
                                  : admins.length <= 1
                                    ? 'At least one admin must remain'
                                    : `Delete ${row.email}`
                              }
                              className={`px-2.5 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1 ${
                                isSelf || admins.length <= 1
                                  ? 'text-slate-600 cursor-not-allowed'
                                  : confirmDeleteEmail === row.email
                                    ? 'bg-rose-600 text-white cursor-pointer'
                                    : 'text-rose-400 hover:bg-rose-500/10 cursor-pointer'
                              }`}
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>
                                {confirmDeleteEmail === row.email ? 'Confirm?' : 'Delete'}
                              </span>
                            </button>
                          </div>
                        </td>
                      </tr>
                      {isResetting && (
                        <tr className="bg-slate-900/50">
                          <td colSpan={4} className="px-5 py-3">
                            <form
                              onSubmit={handleUpdateAdminPassword}
                              className="flex flex-wrap items-center gap-2.5"
                            >
                              <span className="text-xs text-slate-300">
                                New password for{' '}
                                <span className="font-mono text-white">{row.email}</span>:
                              </span>
                              <div className="relative flex-1 min-w-[200px] max-w-xs">
                                <input
                                  type={showResetAdminPass ? 'text' : 'password'}
                                  value={resetAdminPassword}
                                  onChange={(e) => setResetAdminPassword(e.target.value)}
                                  placeholder="Min 6 characters"
                                  autoComplete="new-password"
                                  minLength={6}
                                  maxLength={128}
                                  required
                                  className="w-full h-9 bg-[#090D16] border border-slate-700 rounded-md pl-3 pr-8 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowResetAdminPass((v) => !v)}
                                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                                  aria-label={showResetAdminPass ? 'Hide password' : 'Show password'}
                                >
                                  {showResetAdminPass ? (
                                    <EyeOff className="w-3.5 h-3.5" />
                                  ) : (
                                    <Eye className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                              <button
                                type="submit"
                                disabled={busy}
                                className="h-9 px-3.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                              >
                                {busy ? 'Saving...' : 'Update Password'}
                              </button>
                            </form>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
