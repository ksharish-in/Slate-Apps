/**
 * Multi-User, Multi-Organization Tenant Isolation & Anti-Escalation Integration Tests.
 *
 * Execution behavior:
 *   - Automatically SKIPPED when real Supabase credentials (NEXT_PUBLIC_SUPABASE_URL,
 *     NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY) are not configured.
 *   - NEVER fabricates passing connectivity or mock RLS outcomes.
 *
 * To execute against your configured Supabase project or local Supabase CLI:
 *   1. Copy .env.example -> .env and fill in real project credentials.
 *   2. Push migrations (`supabase db push` or `supabase db reset`).
 *   3. Run: `npm run test:isolation`
 */

import 'dotenv/config';
import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminSupabaseClient } from '../lib/supabase/admin';
import { getPublicSupabaseEnv, getSupabaseConfigStatus } from '../lib/supabase/env';
import type { Database } from '../lib/supabase/types';

const configStatus = getSupabaseConfigStatus();
const describeLive = configStatus.adminReady ? describe : describe.skip;

interface TestActor {
  id: string;
  email: string;
  password: string;
  client: SupabaseClient<Database>;
}

async function createAuthenticatedActor(
  admin: SupabaseClient<Database>,
  prefix: string,
): Promise<TestActor> {
  const { url, publishableKey } = getPublicSupabaseEnv();
  const suffix = crypto.randomBytes(6).toString('hex');
  const email = `${prefix}.${suffix}@isolation.slate-ai.test`;
  const password = `SlateTest!${crypto.randomBytes(12).toString('hex')}`;

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: `Test ${prefix}` },
  });

  if (createError || !created.user) {
    throw new Error(`Failed to provision test user ${prefix}: ${createError?.message}`);
  }

  const client = createClient<Database>(url, publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) {
    throw new Error(`Failed to sign in test user ${prefix}: ${signInError.message}`);
  }

  return {
    id: created.user.id,
    email,
    password,
    client,
  };
}

describeLive('Live Supabase Multi-Tenant Isolation & Anti-Escalation Suite', () => {
  let admin: SupabaseClient<Database>;
  let orgAlphaOwner: TestActor;
  let orgAlphaMember: TestActor;
  let orgBetaOwner: TestActor;

  let orgAlphaId = '';
  let orgAlphaWorkspaceId = '';
  let orgAlphaTeamId = '';
  let orgBetaId = '';
  let orgBetaWorkspaceId = '';

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    admin = createAdminSupabaseClient();

    orgAlphaOwner = await createAuthenticatedActor(admin, 'alpha-owner');
    orgAlphaMember = await createAuthenticatedActor(admin, 'alpha-member');
    orgBetaOwner = await createAuthenticatedActor(admin, 'beta-owner');
    createdUserIds.push(orgAlphaOwner.id, orgAlphaMember.id, orgBetaOwner.id);

    const suffix = crypto.randomBytes(4).toString('hex');

    // 1. Alpha Owner creates Org Alpha via trusted RPC
    const { data: alphaOrgRows, error: alphaErr } = await orgAlphaOwner.client.rpc(
      'create_organization_with_owner',
      { p_name: `Org Alpha ${suffix}`, p_slug: `org-alpha-${suffix}` },
    );
    if (alphaErr || !alphaOrgRows?.[0]) {
      throw new Error(`Failed creating Org Alpha: ${alphaErr?.message}`);
    }
    orgAlphaId = alphaOrgRows[0].organization_id;
    orgAlphaWorkspaceId = alphaOrgRows[0].workspace_id;
    createdOrgIds.push(orgAlphaId);

    // 2. Beta Owner creates Org Beta via trusted RPC
    const { data: betaOrgRows, error: betaErr } = await orgBetaOwner.client.rpc(
      'create_organization_with_owner',
      { p_name: `Org Beta ${suffix}`, p_slug: `org-beta-${suffix}` },
    );
    if (betaErr || !betaOrgRows?.[0]) {
      throw new Error(`Failed creating Org Beta: ${betaErr?.message}`);
    }
    orgBetaId = betaOrgRows[0].organization_id;
    orgBetaWorkspaceId = betaOrgRows[0].workspace_id;
    createdOrgIds.push(orgBetaId);

    // 3. Invite Alpha Member into Org Alpha with role = 'member' and accept via trusted RPC
    const { data: memberRole } = await admin
      .from('roles')
      .select('id')
      .eq('key', 'member')
      .single();
    if (!memberRole) {
      throw new Error('Missing seeded member role');
    }

    const rawInviteToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawInviteToken).digest('hex');

    const { error: inviteErr } = await orgAlphaOwner.client.from('invitations').insert({
      organization_id: orgAlphaId,
      workspace_id: orgAlphaWorkspaceId,
      email: orgAlphaMember.email.toLowerCase(),
      role_id: memberRole.id,
      token_hash: tokenHash,
      invited_by: orgAlphaOwner.id,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
    if (inviteErr) {
      throw new Error(`Failed creating invitation: ${inviteErr.message}`);
    }

    const { error: acceptErr } = await orgAlphaMember.client.rpc(
      'accept_organization_invitation',
      { p_raw_token: rawInviteToken },
    );
    if (acceptErr) {
      throw new Error(`Failed accepting invitation: ${acceptErr.message}`);
    }

    // 4. Create a team inside Org Alpha as Owner
    const { data: team, error: teamErr } = await orgAlphaOwner.client
      .from('teams')
      .insert({
        organization_id: orgAlphaId,
        workspace_id: orgAlphaWorkspaceId,
        name: 'Alpha Core Team',
        slug: `alpha-team-${suffix}`,
        created_by: orgAlphaOwner.id,
      })
      .select('id')
      .single();
    if (teamErr || !team) {
      throw new Error(`Failed creating Alpha team: ${teamErr?.message}`);
    }
    orgAlphaTeamId = team.id;
  });

  afterAll(async () => {
    if (!admin) return;
    for (const orgId of createdOrgIds) {
      await admin.from('organizations').delete().eq('id', orgId);
    }
    for (const userId of createdUserIds) {
      await admin.auth.admin.deleteUser(userId);
    }
  });

  it('blocks Org Beta user from reading any Org Alpha tenant rows', async () => {
    const [orgs, members, workspaces, wsMembers, teams, invites] = await Promise.all([
      orgBetaOwner.client.from('organizations').select('id').eq('id', orgAlphaId),
      orgBetaOwner.client.from('organization_members').select('id').eq('organization_id', orgAlphaId),
      orgBetaOwner.client.from('workspaces').select('id').eq('organization_id', orgAlphaId),
      orgBetaOwner.client.from('workspace_members').select('id').eq('organization_id', orgAlphaId),
      orgBetaOwner.client.from('teams').select('id').eq('organization_id', orgAlphaId),
      orgBetaOwner.client.from('invitations').select('id').eq('organization_id', orgAlphaId),
    ]);

    expect(orgs.data).toEqual([]);
    expect(members.data).toEqual([]);
    expect(workspaces.data).toEqual([]);
    expect(wsMembers.data).toEqual([]);
    expect(teams.data).toEqual([]);
    expect(invites.data).toEqual([]);
  });

  it('blocks Org Beta user from creating or mutating resources in Org Alpha', async () => {
    const insertWorkspace = await orgBetaOwner.client.from('workspaces').insert({
      organization_id: orgAlphaId,
      name: 'Unauthorized Workspace',
      slug: 'unauth-ws',
    });
    expect(insertWorkspace.error).not.toBeNull();

    const updateTeam = await orgBetaOwner.client
      .from('teams')
      .update({ name: 'Hijacked Team' })
      .eq('id', orgAlphaTeamId)
      .select('id');
    expect(updateTeam.data ?? []).toEqual([]);

    const updateOrg = await orgBetaOwner.client
      .from('organizations')
      .update({ name: 'Hijacked Org' })
      .eq('id', orgAlphaId)
      .select('id');
    expect(updateOrg.data ?? []).toEqual([]);
  });

  it('prevents a regular member from self-escalating to owner, admin, or platform_super_admin', async () => {
    const { data: privilegedRoles } = await admin
      .from('roles')
      .select('id, key')
      .in('key', ['owner', 'admin', 'platform_super_admin']);

    const ownerRole = privilegedRoles?.find((r) => r.key === 'owner');
    const adminRole = privilegedRoles?.find((r) => r.key === 'admin');
    const superAdminRole = privilegedRoles?.find((r) => r.key === 'platform_super_admin');

    expect(ownerRole && adminRole && superAdminRole).toBeTruthy();

    // 1. Direct UPDATE on organization_members must affect 0 rows / fail RLS
    const directUpdate = await orgAlphaMember.client
      .from('organization_members')
      .update({ role_id: ownerRole!.id })
      .eq('organization_id', orgAlphaId)
      .eq('user_id', orgAlphaMember.id)
      .select('id');
    expect(directUpdate.data ?? []).toEqual([]);

    // 2. Direct INSERT into organization_members must fail RLS
    const directInsert = await orgAlphaMember.client.from('organization_members').insert({
      organization_id: orgBetaId,
      user_id: orgAlphaMember.id,
      role_id: adminRole!.id,
    });
    expect(directInsert.error).not.toBeNull();

    // 3. Direct UPDATE on profiles.is_platform_super_admin must be rejected
    const superAdminEscalation = await orgAlphaMember.client
      .from('profiles')
      .update({ is_platform_super_admin: true })
      .eq('id', orgAlphaMember.id);
    expect(superAdminEscalation.error).not.toBeNull();

    // 4. Trusted RPC must reject self-escalation
    const rpcSelfEscalate = await orgAlphaMember.client.rpc('update_organization_member_role', {
      p_organization_id: orgAlphaId,
      p_target_user_id: orgAlphaMember.id,
      p_new_role_key: 'admin',
    });
    expect(rpcSelfEscalate.error).not.toBeNull();

    // 5. Even an org owner cannot grant platform_super_admin to another member
    const ownerGrantSuperAdmin = await orgAlphaOwner.client.rpc('update_organization_member_role', {
      p_organization_id: orgAlphaId,
      p_target_user_id: orgAlphaMember.id,
      p_new_role_key: 'platform_super_admin',
    });
    expect(ownerGrantSuperAdmin.error).not.toBeNull();
  });

  it('prevents inviting a user with owner or platform_super_admin role', async () => {
    const { data: ownerRole } = await admin.from('roles').select('id').eq('key', 'owner').single();
    const { data: superRole } = await admin
      .from('roles')
      .select('id')
      .eq('key', 'platform_super_admin')
      .single();

    const ownerInvite = await orgAlphaOwner.client.from('invitations').insert({
      organization_id: orgAlphaId,
      email: 'attacker.owner@isolation.slate-ai.test',
      role_id: ownerRole!.id,
      token_hash: crypto.createHash('sha256').update(crypto.randomBytes(16)).digest('hex'),
      invited_by: orgAlphaOwner.id,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(ownerInvite.error).not.toBeNull();

    const superInvite = await orgAlphaOwner.client.from('invitations').insert({
      organization_id: orgAlphaId,
      email: 'attacker.super@isolation.slate-ai.test',
      role_id: superRole!.id,
      token_hash: crypto.createHash('sha256').update(crypto.randomBytes(16)).digest('hex'),
      invited_by: orgAlphaOwner.id,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(superInvite.error).not.toBeNull();
  });

  it('strictly isolates user_preferences per user', async () => {
    const otherPrefs = await orgBetaOwner.client
      .from('user_preferences')
      .select('*')
      .eq('user_id', orgAlphaOwner.id);
    expect(otherPrefs.data).toEqual([]);

    const ownPrefs = await orgBetaOwner.client
      .from('user_preferences')
      .update({ theme: 'dark', active_workspace_id: orgBetaWorkspaceId })
      .eq('user_id', orgBetaOwner.id)
      .select('theme')
      .single();
    expect(ownPrefs.error).toBeNull();
    expect(ownPrefs.data?.theme).toBe('dark');
  });
});
