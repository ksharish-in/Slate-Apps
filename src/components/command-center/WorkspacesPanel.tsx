/**
 * Workspace Management Panel inside the Slate Command Center.
 * Supports: Create workspace, Rename workspace, Switch active workspace,
 * and Manage workspace members (add, update role, remove) strictly gated by server permissions.
 */

import React, { useMemo, useState } from 'react';
import { Check, Loader2, Pencil, Plus, Trash2, Users, X } from 'lucide-react';
import type {
  OrganizationOverviewPayload,
  SessionWorkspaceSummary,
} from '../../../server/session-context';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';

type WorkspaceRole = 'admin' | 'analyst' | 'member' | 'viewer';

export function WorkspacesPanel({
  overview,
  activeWorkspaceId,
  canManageWorkspaces,
  onOverviewUpdated,
  onSelectWorkspace,
}: {
  overview: OrganizationOverviewPayload;
  activeWorkspaceId: string | null;
  canManageWorkspaces: boolean;
  onOverviewUpdated: (next: OrganizationOverviewPayload) => void;
  onSelectWorkspace: (workspaceId: string) => Promise<void>;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [creating, setCreating] = useState(false);

  const [renamingWs, setRenamingWs] = useState<SessionWorkspaceSummary | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renameDesc, setRenameDesc] = useState('');
  const [renaming, setRenaming] = useState(false);

  const [managingWsId, setManagingWsId] = useState<string | null>(
    activeWorkspaceId ?? overview.workspaces[0]?.id ?? null,
  );
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedRole, setSelectedRole] = useState<WorkspaceRole>('member');
  const [mutatingMember, setMutatingMember] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const managingWorkspace = useMemo(
    () => overview.workspaces.find((w) => w.id === managingWsId) ?? overview.workspaces[0] ?? null,
    [overview.workspaces, managingWsId],
  );

  const assignedMembers = useMemo(() => {
    if (!managingWorkspace) return [];
    return overview.workspaceMembers.filter((m) => m.workspaceId === managingWorkspace.id);
  }, [overview.workspaceMembers, managingWorkspace]);

  const unassignedOrgMembers = useMemo(() => {
    const assignedSet = new Set(assignedMembers.map((m) => m.userId));
    return overview.members.filter((m) => !assignedSet.has(m.userId));
  }, [overview.members, assignedMembers]);

  const memberCountByWs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const wm of overview.workspaceMembers) {
      counts.set(wm.workspaceId, (counts.get(wm.workspaceId) ?? 0) + 1);
    }
    return counts;
  }, [overview.workspaceMembers]);

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (newName.trim().length < 2) {
      setError('Workspace name must be at least 2 characters.');
      return;
    }

    setCreating(true);
    try {
      const res = await slateApi.createWorkspace(overview.organization.id, {
        name: newName.trim(),
        description: newDesc.trim() || null,
      });
      onOverviewUpdated(res.overview);
      setNewName('');
      setNewDesc('');
      setShowCreate(false);
      setSuccess('Workspace created.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create workspace.');
    } finally {
      setCreating(false);
    }
  };

  const openRename = (ws: SessionWorkspaceSummary) => {
    setRenamingWs(ws);
    setRenameName(ws.name);
    setRenameDesc(ws.description ?? '');
    setError(null);
    setSuccess(null);
  };

  const handleRenameWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingWs) return;
    setError(null);
    setSuccess(null);

    if (renameName.trim().length < 2) {
      setError('Workspace name must be at least 2 characters.');
      return;
    }

    setRenaming(true);
    try {
      const res = await slateApi.renameWorkspace(renamingWs.id, {
        name: renameName.trim(),
        description: renameDesc.trim() || null,
      });
      onOverviewUpdated(res.overview);
      setRenamingWs(null);
      setSuccess('Workspace updated.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update workspace.');
    } finally {
      setRenaming(false);
    }
  };

  const handleAddWorkspaceMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managingWorkspace || !selectedUserId) return;
    setError(null);
    setSuccess(null);
    setMutatingMember(true);
    try {
      const updated = await slateApi.manageWorkspaceMember(managingWorkspace.id, {
        userId: selectedUserId,
        roleKey: selectedRole,
      });
      onOverviewUpdated(updated);
      setSelectedUserId('');
      setSuccess('Workspace member access updated.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update workspace member.');
    } finally {
      setMutatingMember(false);
    }
  };

  const handleUpdateWorkspaceMemberRole = async (userId: string, roleKey: WorkspaceRole) => {
    if (!managingWorkspace) return;
    setError(null);
    setSuccess(null);
    setMutatingMember(true);
    try {
      const updated = await slateApi.manageWorkspaceMember(managingWorkspace.id, {
        userId,
        roleKey,
      });
      onOverviewUpdated(updated);
      setSuccess('Workspace member role saved.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update member role.');
    } finally {
      setMutatingMember(false);
    }
  };

  const handleRemoveWorkspaceMember = async (userId: string) => {
    if (!managingWorkspace) return;
    setError(null);
    setSuccess(null);
    setMutatingMember(true);
    try {
      const updated = await slateApi.removeWorkspaceMember(managingWorkspace.id, userId);
      onOverviewUpdated(updated);
      setSuccess('Member removed from workspace.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to remove workspace member.');
    } finally {
      setMutatingMember(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Workspaces
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Organize intelligence initiatives, rename environments, and control workspace-level access.
          </p>
        </div>

        {canManageWorkspaces && (
          <button
            type="button"
            onClick={() => {
              setShowCreate((v) => !v);
              setError(null);
              setSuccess(null);
            }}
            className="inline-flex h-9 items-center gap-2 rounded-md bg-[#86BC25] px-3.5 text-sm font-semibold text-[#0A0C0F] transition-colors hover:bg-[#75A61E] whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New workspace</span>
          </button>
        )}
      </div>

      {error && <FeedbackBanner variant="error" message={error} />}
      {success && <FeedbackBanner variant="success" message={success} />}

      {/* Create Workspace Form */}
      {showCreate && canManageWorkspaces && (
        <form
          onSubmit={handleCreateWorkspace}
          className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-100">Create workspace</h3>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              aria-label="Close create workspace form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="create-ws-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Workspace name
              </label>
              <input
                id="create-ws-name"
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Market Intelligence"
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none focus:ring-2 focus:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="create-ws-desc" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Description <span className="font-normal text-zinc-400 dark:text-zinc-500">(optional)</span>
              </label>
              <input
                id="create-ws-desc"
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Competitor monitors and quarterly briefs"
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none focus:ring-2 focus:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="h-9 rounded-md border border-zinc-300 bg-white px-3.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-[#86BC25] px-4 text-sm font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
            >
              {creating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>Create workspace</span>
            </button>
          </div>
        </form>
      )}

      {/* Rename Workspace Form */}
      {renamingWs && canManageWorkspaces && (
        <form
          onSubmit={handleRenameWorkspace}
          className="rounded-lg border border-zinc-300 bg-white p-5 space-y-4 dark:border-zinc-700 dark:bg-[#13161B]"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-100">
              Rename workspace: {renamingWs.name}
            </h3>
            <button
              type="button"
              onClick={() => setRenamingWs(null)}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              aria-label="Close rename workspace form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="rename-ws-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                New name
              </label>
              <input
                id="rename-ws-name"
                type="text"
                required
                value={renameName}
                onChange={(e) => setRenameName(e.target.value)}
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none focus:ring-2 focus:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="rename-ws-desc" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Description
              </label>
              <input
                id="rename-ws-desc"
                type="text"
                value={renameDesc}
                onChange={(e) => setRenameDesc(e.target.value)}
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none focus:ring-2 focus:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setRenamingWs(null)}
              className="h-9 rounded-md border border-zinc-300 bg-white px-3.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={renaming}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-[#86BC25] px-4 text-sm font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
            >
              {renaming && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>Save changes</span>
            </button>
          </div>
        </form>
      )}

      {/* High-Density Workspaces Table */}
      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                <th className="px-5 py-3">Workspace</th>
                <th className="px-5 py-3">Slug</th>
                <th className="px-5 py-3 text-right">Members</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {overview.workspaces.map((ws) => {
                const isActive = ws.id === activeWorkspaceId;
                const isSelectedForMembers = ws.id === managingWorkspace?.id;
                const count = memberCountByWs.get(ws.id) ?? 0;

                return (
                  <tr
                    key={ws.id}
                    className={`transition-colors hover:bg-zinc-50/80 dark:hover:bg-zinc-900/50 ${
                      isSelectedForMembers ? 'bg-zinc-50/50 dark:bg-zinc-900/35' : ''
                    }`}
                  >
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">
                        {ws.name}
                        {ws.isDefault && (
                          <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                            · Default
                          </span>
                        )}
                        {isActive && (
                          <span className="ml-2 text-xs font-medium text-[#4B6E10] dark:text-[#86BC25]">
                            · Active
                          </span>
                        )}
                      </div>
                      {ws.description && (
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{ws.description}</p>
                      )}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-zinc-600 dark:text-zinc-400">{ws.slug}</td>
                    <td className="px-5 py-3.5 text-right font-mono text-xs text-zinc-700 tabular-nums dark:text-zinc-300">
                      {count}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-3 text-xs font-medium">
                        {!isActive && (
                          <button
                            type="button"
                            onClick={() => void onSelectWorkspace(ws.id)}
                            className="inline-flex items-center gap-1 text-zinc-700 hover:text-zinc-950 whitespace-nowrap dark:text-zinc-300 dark:hover:text-white"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Switch</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setManagingWsId(ws.id)}
                          className="inline-flex items-center gap-1 text-zinc-700 hover:text-zinc-950 whitespace-nowrap dark:text-zinc-300 dark:hover:text-white"
                        >
                          <Users className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Members</span>
                        </button>
                        {canManageWorkspaces && (
                          <button
                            type="button"
                            onClick={() => openRename(ws)}
                            className="inline-flex items-center gap-1 text-zinc-700 hover:text-zinc-950 whitespace-nowrap dark:text-zinc-300 dark:hover:text-white"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Rename</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Workspace Members Management Section */}
      {managingWorkspace && (
        <section className="space-y-4 border-t border-zinc-200 pt-8 dark:border-zinc-800">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-100">
                Workspace members — {managingWorkspace.name}
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                Assign active organization members to this workspace and manage their scoped role.
              </p>
            </div>
          </div>

          {canManageWorkspaces && unassignedOrgMembers.length > 0 && (
            <form
              onSubmit={handleAddWorkspaceMember}
              className="flex flex-wrap items-end gap-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <div className="min-w-[220px] flex-1 space-y-1">
                <label
                  htmlFor="add-ws-member"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Organization member
                </label>
                <select
                  id="add-ws-member"
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="">Select member...</option>
                  {unassignedOrgMembers.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.fullName ? `${m.fullName} (${m.email})` : m.email}
                    </option>
                  ))}
                </select>
              </div>

              <div className="w-40 space-y-1">
                <label htmlFor="add-ws-role" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Workspace role
                </label>
                <select
                  id="add-ws-role"
                  value={selectedRole}
                  onChange={(e) => setSelectedRole(e.target.value as WorkspaceRole)}
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="admin">Admin</option>
                  <option value="analyst">Analyst</option>
                  <option value="member">Member</option>
                  <option value="viewer">Viewer</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={mutatingMember || !selectedUserId}
                className="inline-flex h-9 items-center gap-2 rounded-md bg-[#86BC25] px-4 text-sm font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {mutatingMember && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>Assign to workspace</span>
              </button>
            </form>
          )}

          <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            {assignedMembers.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No members explicitly assigned to this workspace yet.
              </p>
            ) : (
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                    <th className="px-5 py-3">Member</th>
                    <th className="px-5 py-3">Workspace role</th>
                    {canManageWorkspaces && <th className="px-5 py-3 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {assignedMembers.map((member) => (
                    <tr key={member.id} className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/50">
                      <td className="px-5 py-3">
                        <div className="font-medium text-zinc-900 dark:text-zinc-100">
                          {member.fullName || member.email}
                        </div>
                        {member.fullName && (
                          <div className="text-xs text-zinc-500 dark:text-zinc-400">{member.email}</div>
                        )}
                      </td>
                      <td className="px-5 py-3">
                        {canManageWorkspaces ? (
                          <select
                            aria-label={`Workspace role for ${member.email}`}
                            value={member.roleKey}
                            disabled={mutatingMember}
                            onChange={(e) =>
                              void handleUpdateWorkspaceMemberRole(
                                member.userId,
                                e.target.value as WorkspaceRole,
                              )
                            }
                            className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-800 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                          >
                            <option value="admin">Admin</option>
                            <option value="analyst">Analyst</option>
                            <option value="member">Member</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        ) : (
                          <span className="text-sm text-zinc-700 dark:text-zinc-300">{member.roleName}</span>
                        )}
                      </td>
                      {canManageWorkspaces && (
                        <td className="px-5 py-3 text-right">
                          <button
                            type="button"
                            disabled={mutatingMember}
                            onClick={() => void handleRemoveWorkspaceMember(member.userId)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-900 disabled:opacity-50 whitespace-nowrap dark:text-red-400 dark:hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
