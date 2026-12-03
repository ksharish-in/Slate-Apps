/**
 * Organization Members & Invitations Management Panel.
 * Enforces server-verified permissions for inviting users, revoking invitations,
 * changing member roles, and removing members.
 */

import React, { useState } from 'react';
import { Check, Copy, Loader2, MailPlus, Trash2 } from 'lucide-react';
import type { OrganizationOverviewPayload } from '../../../server/session-context';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';

type InvitableRole = 'admin' | 'analyst' | 'member' | 'viewer';
type OrgRole = 'owner' | 'admin' | 'analyst' | 'member' | 'viewer';

export function MembersPanel({
  overview,
  currentUserId,
  canInvite,
  canManageRoles,
  onOverviewUpdated,
}: {
  overview: OrganizationOverviewPayload;
  currentUserId: string;
  canInvite: boolean;
  canManageRoles: boolean;
  onOverviewUpdated: (next: OrganizationOverviewPayload) => void;
}) {
  const isOwner = overview.organization.roleKey === 'owner';

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InvitableRole>('member');
  const [inviteWorkspaceId, setInviteWorkspaceId] = useState<string>('');
  const [inviting, setInviting] = useState(false);
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRemoveUserId, setConfirmRemoveUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setGeneratedInviteUrl(null);

    if (!inviteEmail.trim()) {
      setError('Enter the email address of the person you want to invite.');
      return;
    }

    setInviting(true);
    try {
      const res = await slateApi.createInvitation(overview.organization.id, {
        email: inviteEmail.trim(),
        roleKey: inviteRole,
        workspaceId: inviteWorkspaceId || null,
      });
      onOverviewUpdated(res.overview);
      setGeneratedInviteUrl(res.inviteUrl);
      setInviteEmail('');
      setSuccess(`Invitation created for ${res.invitation.email}. Share the one-time invite link below.`);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create invitation.');
    } finally {
      setInviting(false);
    }
  };

  const handleCopyInviteUrl = async () => {
    if (!generatedInviteUrl) return;
    try {
      await navigator.clipboard.writeText(generatedInviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted context; input stays selectable
    }
  };

  const handleRoleChange = async (userId: string, roleKey: OrgRole) => {
    setError(null);
    setSuccess(null);
    setBusyId(userId);
    try {
      const updated = await slateApi.updateOrganizationMemberRole(
        overview.organization.id,
        userId,
        roleKey,
      );
      onOverviewUpdated(updated);
      setSuccess('Member role updated.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update member role.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveMember = async (userId: string) => {
    setError(null);
    setSuccess(null);
    setBusyId(userId);
    try {
      const updated = await slateApi.removeOrganizationMember(overview.organization.id, userId);
      onOverviewUpdated(updated);
      setConfirmRemoveUserId(null);
      setSuccess('Member removed from organization.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to remove member.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeInvitation = async (invitationId: string) => {
    setError(null);
    setSuccess(null);
    setBusyId(invitationId);
    try {
      const updated = await slateApi.revokeInvitation(invitationId);
      onOverviewUpdated(updated);
      setSuccess('Invitation revoked.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to revoke invitation.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          Members &amp; invitations
        </h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Manage organization access, issue single-use invitation links, and govern member roles.
        </p>
      </div>

      {error && <FeedbackBanner variant="error" message={error} />}
      {success && <FeedbackBanner variant="success" message={success} />}

      {/* Generated Invite Link Notice */}
      {generatedInviteUrl && (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 space-y-2 dark:border-zinc-800 dark:bg-zinc-900/70">
          <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
            One-time invitation link (not retrievable once dismissed)
          </p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={generatedInviteUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="h-9 flex-1 rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
            />
            <button
              type="button"
              onClick={() => void handleCopyInviteUrl()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copy link</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Invite User Form */}
      {canInvite ? (
        <form
          id="invite-member"
          onSubmit={handleSendInvite}
          className="scroll-mt-20 rounded-lg border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-950 dark:text-zinc-100">
            <MailPlus className="h-4 w-4 text-zinc-600 dark:text-zinc-400" aria-hidden="true" />
            <span>Invite user to {overview.organization.name}</span>
          </div>

          <div className="grid gap-4 sm:grid-cols-4">
            <div className="sm:col-span-2 space-y-1">
              <label htmlFor="invite-email" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Email address
              </label>
              <input
                id="invite-email"
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@company.com"
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-base sm:text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none focus:ring-2 focus:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="invite-role" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Role
              </label>
              <select
                id="invite-role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as InvitableRole)}
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-base sm:text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {isOwner && <option value="admin">Admin</option>}
                <option value="analyst">Analyst</option>
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="invite-ws" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Workspace <span className="font-normal text-zinc-400 dark:text-zinc-500">(optional)</span>
              </label>
              <select
                id="invite-ws"
                value={inviteWorkspaceId}
                onChange={(e) => setInviteWorkspaceId(e.target.value)}
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-base sm:text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Organization only</option>
                {overview.workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Invitations expire after 7 days and can only be accepted by the invited email account.
            </p>
            <button
              type="submit"
              disabled={inviting}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-[#86BC25] px-4 text-sm font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {inviting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>Create invitation</span>
            </button>
          </div>
        </form>
      ) : (
        <FeedbackBanner
          variant="info"
          message={`Your current role (${overview.organization.roleName}) can view active members but cannot invite new members or modify roles. Contact an organization Owner or Admin to manage invitations.`}
        />
      )}

      {/* Active Members Table */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-100">
            Active members{' '}
            <span className="ml-1 font-mono text-xs font-normal text-zinc-500 tabular-nums dark:text-zinc-400">
              ({overview.members.length})
            </span>
          </h3>
        </div>

        <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                  <th className="px-5 py-3">Member</th>
                  <th className="px-5 py-3">Role</th>
                  <th className="px-5 py-3">Joined</th>
                  {canManageRoles && <th className="px-5 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {overview.members.map((member) => {
                  const isSelf = member.userId === currentUserId;
                  const targetIsPrivileged = member.roleKey === 'owner' || member.roleKey === 'admin';
                  const canEditTarget =
                    canManageRoles && !isSelf && (isOwner || !targetIsPrivileged);
                  const isBusy = busyId === member.userId;

                  return (
                    <tr key={member.id} className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/50">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-zinc-900 dark:text-zinc-100">
                          {member.fullName || member.email}
                          {isSelf && (
                            <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">· You</span>
                          )}
                        </div>
                        {member.fullName && (
                          <div className="text-xs text-zinc-500 dark:text-zinc-400">{member.email}</div>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        {canEditTarget ? (
                          <select
                            aria-label={`Organization role for ${member.email}`}
                            value={member.roleKey}
                            disabled={isBusy}
                            onChange={(e) =>
                              void handleRoleChange(member.userId, e.target.value as OrgRole)
                            }
                            className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-800 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                          >
                            {isOwner && <option value="owner">Owner</option>}
                            {isOwner && <option value="admin">Admin</option>}
                            <option value="analyst">Analyst</option>
                            <option value="member">Member</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        ) : (
                          <span className="text-sm text-zinc-700 dark:text-zinc-300">{member.roleName}</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                        {new Date(member.joinedAt).toLocaleDateString()}
                      </td>
                      {canManageRoles && (
                        <td className="px-5 py-3.5 text-right">
                          {canEditTarget ? (
                            confirmRemoveUserId === member.userId ? (
                              <div className="inline-flex items-center gap-2 text-xs">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleRemoveMember(member.userId)}
                                  className="font-medium text-red-700 hover:text-red-900 whitespace-nowrap dark:text-red-400 dark:hover:text-red-300"
                                >
                                  Confirm remove
                                </button>
                                <span className="text-zinc-300 dark:text-zinc-700">/</span>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveUserId(null)}
                                  className="text-zinc-600 hover:text-zinc-900 whitespace-nowrap dark:text-zinc-400 dark:hover:text-zinc-100"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmRemoveUserId(member.userId)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-900 disabled:opacity-50 whitespace-nowrap dark:text-red-400 dark:hover:text-red-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Remove</span>
                              </button>
                            )
                          ) : (
                            <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Pending Invitations Table (visible only to authorized inviters) */}
      {canInvite && (
        <section className="space-y-3 border-t border-zinc-200 pt-6 dark:border-zinc-800">
          <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-100">
            Pending invitations{' '}
            <span className="ml-1 font-mono text-xs font-normal text-zinc-500 tabular-nums dark:text-zinc-400">
              ({overview.invitations.length})
            </span>
          </h3>

          <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            {overview.invitations.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No pending invitations for this organization.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                      <th className="px-5 py-3">Email</th>
                      <th className="px-5 py-3">Role</th>
                      <th className="px-5 py-3">Expires</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {overview.invitations.map((inv) => (
                      <tr key={inv.id} className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/50">
                        <td className="px-5 py-3 font-medium text-zinc-900 dark:text-zinc-100">{inv.email}</td>
                        <td className="px-5 py-3 text-zinc-700 dark:text-zinc-300">{inv.roleName}</td>
                        <td className="px-5 py-3 font-mono text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                          {new Date(inv.expiresAt).toLocaleDateString()}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <button
                            type="button"
                            disabled={busyId === inv.id}
                            onClick={() => void handleRevokeInvitation(inv.id)}
                            className="text-xs font-medium text-red-700 hover:text-red-900 disabled:opacity-50 whitespace-nowrap dark:text-red-400 dark:hover:text-red-300"
                          >
                            Revoke
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
