/**
 * Typed PostgreSQL schema definitions for Slate AI core tenancy & RBAC tables.
 * Kept in sync with supabase/migrations/*.sql.
 * Regenerate via Supabase CLI when schema evolves:
 *   supabase gen types typescript --project-id <ref> > lib/supabase/types.ts
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type RoleScope = 'platform' | 'organization' | 'workspace' | 'team';

export type OrganizationStatus = 'active' | 'suspended' | 'archived';

export type AccountType = 'individual' | 'business';

export type PlanTier = 'starter' | 'pro' | 'enterprise';

export type MembershipStatus = 'active' | 'suspended';

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export type ThemePreference = 'system' | 'light' | 'dark';

export type SystemRoleKey =
  | 'platform_super_admin'
  | 'owner'
  | 'admin'
  | 'analyst'
  | 'member'
  | 'viewer';

export interface Database {
  public: {
    Tables: {
      roles: {
        Row: {
          id: string;
          key: string;
          name: string;
          description: string | null;
          scope: RoleScope;
          hierarchy_rank: number;
          is_system: boolean;
          is_assignable_by_org: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          key: string;
          name: string;
          description?: string | null;
          scope: RoleScope;
          hierarchy_rank: number;
          is_system?: boolean;
          is_assignable_by_org?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          key?: string;
          name?: string;
          description?: string | null;
          scope?: RoleScope;
          hierarchy_rank?: number;
          is_system?: boolean;
          is_assignable_by_org?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      permissions: {
        Row: {
          id: string;
          key: string;
          module: string;
          description: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          key: string;
          module: string;
          description?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          key?: string;
          module?: string;
          description?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      role_permissions: {
        Row: {
          role_id: string;
          permission_id: string;
          created_at: string;
        };
        Insert: {
          role_id: string;
          permission_id: string;
          created_at?: string;
        };
        Update: {
          role_id?: string;
          permission_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'role_permissions_role_id_fkey';
            columns: ['role_id'];
            isOneToOne: false;
            referencedRelation: 'roles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'role_permissions_permission_id_fkey';
            columns: ['permission_id'];
            isOneToOne: false;
            referencedRelation: 'permissions';
            referencedColumns: ['id'];
          },
        ];
      };
      profiles: {
        Row: {
          id: string;
          email: string;
          full_name: string | null;
          avatar_url: string | null;
          job_title: string | null;
          default_organization_id: string | null;
          is_platform_super_admin: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name?: string | null;
          avatar_url?: string | null;
          job_title?: string | null;
          default_organization_id?: string | null;
          is_platform_super_admin?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string;
          full_name?: string | null;
          avatar_url?: string | null;
          job_title?: string | null;
          default_organization_id?: string | null;
          is_platform_super_admin?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profiles_default_organization_id_fkey';
            columns: ['default_organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
        ];
      };
      user_preferences: {
        Row: {
          user_id: string;
          theme: ThemePreference;
          locale: string;
          timezone: string;
          sidebar_collapsed: boolean;
          active_organization_id: string | null;
          active_workspace_id: string | null;
          notification_settings: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          theme?: ThemePreference;
          locale?: string;
          timezone?: string;
          sidebar_collapsed?: boolean;
          active_organization_id?: string | null;
          active_workspace_id?: string | null;
          notification_settings?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          theme?: ThemePreference;
          locale?: string;
          timezone?: string;
          sidebar_collapsed?: boolean;
          active_organization_id?: string | null;
          active_workspace_id?: string | null;
          notification_settings?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_preferences_active_organization_id_fkey';
            columns: ['active_organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_preferences_active_workspace_id_fkey';
            columns: ['active_workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      organizations: {
        Row: {
          id: string;
          name: string;
          slug: string;
          account_type: AccountType;
          status: OrganizationStatus;
          plan_tier: PlanTier;
          settings: Json;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          slug: string;
          account_type?: AccountType;
          status?: OrganizationStatus;
          plan_tier?: PlanTier;
          settings?: Json;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          slug?: string;
          account_type?: AccountType;
          status?: OrganizationStatus;
          plan_tier?: PlanTier;
          settings?: Json;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      organization_members: {
        Row: {
          id: string;
          organization_id: string;
          user_id: string;
          role_id: string;
          status: MembershipStatus;
          invited_by: string | null;
          joined_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          user_id: string;
          role_id: string;
          status?: MembershipStatus;
          invited_by?: string | null;
          joined_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          user_id?: string;
          role_id?: string;
          status?: MembershipStatus;
          invited_by?: string | null;
          joined_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'organization_members_organization_id_fkey';
            columns: ['organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organization_members_role_id_fkey';
            columns: ['role_id'];
            isOneToOne: false;
            referencedRelation: 'roles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organization_members_user_id_profile_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      workspaces: {
        Row: {
          id: string;
          organization_id: string;
          name: string;
          slug: string;
          description: string | null;
          is_default: boolean;
          archived_at: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          name: string;
          slug: string;
          description?: string | null;
          is_default?: boolean;
          archived_at?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          name?: string;
          slug?: string;
          description?: string | null;
          is_default?: boolean;
          archived_at?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'workspaces_organization_id_fkey';
            columns: ['organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
        ];
      };
      workspace_members: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          role_id: string;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          role_id: string;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          workspace_id?: string;
          user_id?: string;
          role_id?: string;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'workspace_members_organization_id_fkey';
            columns: ['organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'workspace_members_workspace_org_fkey';
            columns: ['workspace_id', 'organization_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id', 'organization_id'];
          },
          {
            foreignKeyName: 'workspace_members_role_id_fkey';
            columns: ['role_id'];
            isOneToOne: false;
            referencedRelation: 'roles';
            referencedColumns: ['id'];
          },
        ];
      };
      teams: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string | null;
          name: string;
          slug: string;
          description: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id?: string | null;
          name: string;
          slug: string;
          description?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          workspace_id?: string | null;
          name?: string;
          slug?: string;
          description?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'teams_organization_id_fkey';
            columns: ['organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'teams_workspace_org_fkey';
            columns: ['workspace_id', 'organization_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id', 'organization_id'];
          },
        ];
      };
      team_members: {
        Row: {
          id: string;
          organization_id: string;
          team_id: string;
          user_id: string;
          role_id: string;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          team_id: string;
          user_id: string;
          role_id: string;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          team_id?: string;
          user_id?: string;
          role_id?: string;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'team_members_organization_id_fkey';
            columns: ['organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_members_team_org_fkey';
            columns: ['team_id', 'organization_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id', 'organization_id'];
          },
          {
            foreignKeyName: 'team_members_role_id_fkey';
            columns: ['role_id'];
            isOneToOne: false;
            referencedRelation: 'roles';
            referencedColumns: ['id'];
          },
        ];
      };
      invitations: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string | null;
          email: string;
          role_id: string;
          token_hash: string;
          status: InvitationStatus;
          invited_by: string;
          accepted_by: string | null;
          expires_at: string;
          accepted_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id?: string | null;
          email: string;
          role_id: string;
          token_hash: string;
          status?: InvitationStatus;
          invited_by: string;
          accepted_by?: string | null;
          expires_at: string;
          accepted_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          workspace_id?: string | null;
          email?: string;
          role_id?: string;
          token_hash?: string;
          status?: InvitationStatus;
          invited_by?: string;
          accepted_by?: string | null;
          expires_at?: string;
          accepted_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'invitations_organization_id_fkey';
            columns: ['organization_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'invitations_role_id_fkey';
            columns: ['role_id'];
            isOneToOne: false;
            referencedRelation: 'roles';
            referencedColumns: ['id'];
          },
        ];
      };
      command_briefings: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          briefing_date: string;
          headline: string;
          summary: string;
          highlights: Json;
          is_demo: boolean;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          briefing_date?: string;
          headline: string;
          summary: string;
          highlights?: Json;
          is_demo?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          headline?: string;
          summary?: string;
          highlights?: Json;
          updated_at?: string;
        };
        Relationships: [];
      };
      business_activities: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          actor_type: 'user' | 'agent' | 'workflow' | 'system';
          actor_name: string;
          module: string;
          action_title: string;
          detail: string | null;
          status: 'completed' | 'running' | 'attention' | 'failed';
          is_demo: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          actor_type: 'user' | 'agent' | 'workflow' | 'system';
          actor_name: string;
          module: string;
          action_title: string;
          detail?: string | null;
          status?: 'completed' | 'running' | 'attention' | 'failed';
          is_demo?: boolean;
          created_at?: string;
        };
        Update: {
          status?: 'completed' | 'running' | 'attention' | 'failed';
          detail?: string | null;
        };
        Relationships: [];
      };
      approval_requests: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          module: string;
          requested_by_name: string;
          summary: string;
          status: 'pending' | 'approved' | 'rejected';
          decided_by: string | null;
          decided_at: string | null;
          is_demo: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          module: string;
          requested_by_name: string;
          summary: string;
          status?: 'pending' | 'approved' | 'rejected';
          is_demo?: boolean;
        };
        Update: {
          status?: 'pending' | 'approved' | 'rejected';
          decided_by?: string | null;
          decided_at?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      workspace_workflows: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          name: string;
          trigger_label: string;
          status: 'active' | 'paused' | 'draft';
          runs_today: number;
          success_rate: number;
          last_run_at: string | null;
          is_demo: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          name: string;
          trigger_label: string;
          status?: 'active' | 'paused' | 'draft';
          runs_today?: number;
          success_rate?: number;
          last_run_at?: string | null;
          is_demo?: boolean;
        };
        Update: {
          status?: 'active' | 'paused' | 'draft';
          runs_today?: number;
          success_rate?: number;
          last_run_at?: string | null;
        };
        Relationships: [];
      };
      priority_alerts: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          source_module: string;
          severity: 'critical' | 'high' | 'medium';
          status: 'open' | 'acknowledged' | 'resolved';
          summary: string;
          acknowledged_by: string | null;
          acknowledged_at: string | null;
          is_demo: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          source_module: string;
          severity: 'critical' | 'high' | 'medium';
          status?: 'open' | 'acknowledged' | 'resolved';
          summary: string;
          is_demo?: boolean;
        };
        Update: {
          status?: 'open' | 'acknowledged' | 'resolved';
          acknowledged_by?: string | null;
          acknowledged_at?: string | null;
        };
        Relationships: [];
      };
      workspace_documents: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          collection_name: string;
          file_type: string;
          status: 'indexed' | 'processing' | 'draft';
          updated_by_name: string;
          is_demo: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          collection_name?: string;
          file_type?: string;
          status?: 'indexed' | 'processing' | 'draft';
          updated_by_name: string;
          is_demo?: boolean;
        };
        Update: {
          title?: string;
          status?: 'indexed' | 'processing' | 'draft';
        };
        Relationships: [];
      };
      research_discoveries: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          source_domain: string;
          category: string;
          summary: string;
          confidence: number;
          is_demo: boolean;
          discovered_at: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          source_domain: string;
          category: string;
          summary: string;
          confidence?: number;
          is_demo?: boolean;
        };
        Update: {
          summary?: string;
          confidence?: number;
        };
        Relationships: [];
      };
      business_metrics: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          metric_key: string;
          label: string;
          value_display: string;
          delta_label: string;
          delta_direction: 'up' | 'down' | 'neutral';
          period_label: string;
          is_demo: boolean;
          recorded_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          metric_key: string;
          label: string;
          value_display: string;
          delta_label: string;
          delta_direction?: 'up' | 'down' | 'neutral';
          period_label?: string;
          is_demo?: boolean;
        };
        Update: {
          value_display?: string;
          delta_label?: string;
          delta_direction?: 'up' | 'down' | 'neutral';
        };
        Relationships: [];
      };
      workspace_tasks: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          module: string;
          priority: 'high' | 'medium' | 'low';
          status: 'open' | 'in_progress' | 'completed';
          due_date: string | null;
          assignee_name: string | null;
          created_by: string | null;
          is_demo: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          title: string;
          module?: string;
          priority?: 'high' | 'medium' | 'low';
          status?: 'open' | 'in_progress' | 'completed';
          due_date?: string | null;
          assignee_name?: string | null;
          created_by?: string | null;
          is_demo?: boolean;
        };
        Update: {
          title?: string;
          priority?: 'high' | 'medium' | 'low';
          status?: 'open' | 'in_progress' | 'completed';
          due_date?: string | null;
          assignee_name?: string | null;
        };
        Relationships: [];
      };
      user_notifications: {
        Row: {
          id: string;
          organization_id: string;
          user_id: string;
          title: string;
          body: string;
          module: string;
          read_at: string | null;
          is_demo: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          user_id: string;
          title: string;
          body: string;
          module?: string;
          read_at?: string | null;
          is_demo?: boolean;
        };
        Update: {
          read_at?: string | null;
        };
        Relationships: [];
      };
      ai_conversations: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          title: string;
          model_id: string;
          status: 'active' | 'archived';
          last_message_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          title?: string;
          model_id?: string;
          status?: 'active' | 'archived';
          last_message_at?: string;
        };
        Update: {
          title?: string;
          model_id?: string;
          status?: 'active' | 'archived';
          last_message_at?: string;
        };
        Relationships: [];
      };
      ai_messages: {
        Row: {
          id: string;
          conversation_id: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          role: 'user' | 'assistant' | 'system';
          content: string;
          attachments_json: Json;
          structured_response_json: Json | null;
          citations_json: Json;
          provider: string | null;
          model_id: string | null;
          token_usage_json: Json | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          conversation_id: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          role: 'user' | 'assistant' | 'system';
          content: string;
          attachments_json?: Json;
          structured_response_json?: Json | null;
          citations_json?: Json;
          provider?: string | null;
          model_id?: string | null;
          token_usage_json?: Json | null;
        };
        Update: {
          content?: string;
          structured_response_json?: Json | null;
          citations_json?: Json;
        };
        Relationships: [];
      };
      ai_executions: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          conversation_id: string | null;
          message_id: string | null;
          user_id: string;
          provider: string;
          model_id: string;
          prompt_template_id: string;
          status: 'running' | 'completed' | 'failed' | 'rate_limited' | 'blocked';
          latency_ms: number;
          input_tokens: number;
          output_tokens: number;
          total_tokens: number;
          estimated_cost_usd: number;
          safety_flags_json: Json;
          error_code: string | null;
          error_message: string | null;
          created_at: string;
          completed_at: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          conversation_id?: string | null;
          message_id?: string | null;
          user_id: string;
          provider: string;
          model_id: string;
          prompt_template_id: string;
          status: 'running' | 'completed' | 'failed' | 'rate_limited' | 'blocked';
          latency_ms?: number;
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
          estimated_cost_usd?: number;
          safety_flags_json?: Json;
          error_code?: string | null;
          error_message?: string | null;
          completed_at?: string | null;
        };
        Update: {
          message_id?: string | null;
          status?: 'running' | 'completed' | 'failed' | 'rate_limited' | 'blocked';
          latency_ms?: number;
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
          estimated_cost_usd?: number;
          safety_flags_json?: Json;
          error_code?: string | null;
          error_message?: string | null;
          completed_at?: string | null;
        };
        Relationships: [];
      };
      ai_action_proposals: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          conversation_id: string | null;
          message_id: string | null;
          execution_id: string | null;
          proposed_by_user_id: string;
          tool_name: string;
          title: string;
          summary: string;
          arguments_json: Json;
          sensitivity: 'standard' | 'sensitive';
          requires_approval: boolean;
          required_permission: string;
          state: 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
          approved_by: string | null;
          approved_at: string | null;
          rejected_by: string | null;
          rejected_at: string | null;
          rejection_reason: string | null;
          executed_by: string | null;
          executed_at: string | null;
          execution_result_json: Json | null;
          error_message: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          conversation_id?: string | null;
          message_id?: string | null;
          execution_id?: string | null;
          proposed_by_user_id: string;
          tool_name: string;
          title: string;
          summary: string;
          arguments_json?: Json;
          sensitivity: 'standard' | 'sensitive';
          requires_approval?: boolean;
          required_permission: string;
          state?: 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
        };
        Update: {
          state?: 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
          approved_by?: string | null;
          approved_at?: string | null;
          rejected_by?: string | null;
          rejected_at?: string | null;
          rejection_reason?: string | null;
          executed_by?: string | null;
          executed_at?: string | null;
          execution_result_json?: Json | null;
          error_message?: string | null;
        };
        Relationships: [];
      };
      ai_usage_logs: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          execution_id: string | null;
          provider: string;
          model_id: string;
          request_type: 'chat' | 'stream' | 'structured' | 'agent';
          input_tokens: number;
          output_tokens: number;
          total_tokens: number;
          estimated_cost_usd: number;
          recorded_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          user_id: string;
          execution_id?: string | null;
          provider: string;
          model_id: string;
          request_type?: 'chat' | 'stream' | 'structured' | 'agent';
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
          estimated_cost_usd?: number;
        };
        Update: {
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
          estimated_cost_usd?: number;
        };
        Relationships: [];
      };
      vault_knowledge_spaces: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          name: string;
          slug: string;
          description: string | null;
          is_default: boolean;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          name: string;
          slug: string;
          description?: string | null;
          is_default?: boolean;
          created_by?: string | null;
        };
        Update: {
          name?: string;
          description?: string | null;
          is_default?: boolean;
        };
        Relationships: [];
      };
      vault_documents: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          space_id: string;
          title: string;
          file_name: string;
          mime_type: string;
          file_extension: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'pptx' | 'txt' | 'md';
          size_bytes: number;
          sha256_hash: string;
          storage_bucket: string;
          storage_path: string;
          current_version: number;
          processing_status: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          processing_error: string | null;
          chunk_count: number;
          token_count: number;
          summary_text: string | null;
          summary_json: Json | null;
          metadata_json: Json;
          extracted_text_preview: string | null;
          uploaded_by: string | null;
          indexed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          space_id: string;
          title: string;
          file_name: string;
          mime_type: string;
          file_extension: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'pptx' | 'txt' | 'md';
          size_bytes: number;
          sha256_hash: string;
          storage_bucket?: string;
          storage_path: string;
          current_version?: number;
          processing_status?: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          processing_error?: string | null;
          chunk_count?: number;
          token_count?: number;
          summary_text?: string | null;
          summary_json?: Json | null;
          metadata_json?: Json;
          extracted_text_preview?: string | null;
          uploaded_by?: string | null;
          indexed_at?: string | null;
        };
        Update: {
          space_id?: string;
          title?: string;
          file_name?: string;
          mime_type?: string;
          file_extension?: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'pptx' | 'txt' | 'md';
          size_bytes?: number;
          sha256_hash?: string;
          storage_path?: string;
          current_version?: number;
          processing_status?: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          processing_error?: string | null;
          chunk_count?: number;
          token_count?: number;
          summary_text?: string | null;
          summary_json?: Json | null;
          metadata_json?: Json;
          extracted_text_preview?: string | null;
          indexed_at?: string | null;
        };
        Relationships: [];
      };
      vault_document_versions: {
        Row: {
          id: string;
          document_id: string;
          organization_id: string;
          workspace_id: string;
          version_number: number;
          file_name: string;
          mime_type: string;
          size_bytes: number;
          sha256_hash: string;
          storage_bucket: string;
          storage_path: string;
          processing_status: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          processing_error: string | null;
          extracted_text: string | null;
          chunk_count: number;
          summary_text: string | null;
          uploaded_by: string | null;
          indexed_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          document_id: string;
          organization_id: string;
          workspace_id: string;
          version_number: number;
          file_name: string;
          mime_type: string;
          size_bytes: number;
          sha256_hash: string;
          storage_bucket?: string;
          storage_path: string;
          processing_status?: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          processing_error?: string | null;
          extracted_text?: string | null;
          chunk_count?: number;
          summary_text?: string | null;
          uploaded_by?: string | null;
          indexed_at?: string | null;
        };
        Update: {
          processing_status?: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          processing_error?: string | null;
          extracted_text?: string | null;
          chunk_count?: number;
          summary_text?: string | null;
          indexed_at?: string | null;
        };
        Relationships: [];
      };
      vault_document_chunks: {
        Row: {
          id: string;
          document_id: string;
          version_id: string;
          organization_id: string;
          workspace_id: string;
          space_id: string;
          chunk_index: number;
          page_or_section: string;
          content: string;
          token_estimate: number;
          embedding: string | null;
          metadata_json: Json;
          created_at: string;
        };
        Insert: {
          id?: string;
          document_id: string;
          version_id: string;
          organization_id: string;
          workspace_id: string;
          space_id: string;
          chunk_index: number;
          page_or_section?: string;
          content: string;
          token_estimate?: number;
          embedding?: string | null;
          metadata_json?: Json;
        };
        Update: {
          content?: string;
          embedding?: string | null;
        };
        Relationships: [];
      };
      vault_processing_jobs: {
        Row: {
          id: string;
          document_id: string;
          version_id: string;
          organization_id: string;
          workspace_id: string;
          status: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          attempts: number;
          started_at: string | null;
          completed_at: string | null;
          error_message: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          document_id: string;
          version_id: string;
          organization_id: string;
          workspace_id: string;
          status?: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          attempts?: number;
          started_at?: string | null;
          completed_at?: string | null;
          error_message?: string | null;
        };
        Update: {
          status?: 'uploaded' | 'pending' | 'processing' | 'indexed' | 'failed';
          attempts?: number;
          started_at?: string | null;
          completed_at?: string | null;
          error_message?: string | null;
        };
        Relationships: [];
      };
      verify_templates: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          key: string;
          name: string;
          description: string;
          source_doc_label: string;
          target_doc_label: string;
          schema_json: Json;
          rules_json: Json;
          is_system_default: boolean;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          key: string;
          name: string;
          description: string;
          source_doc_label?: string;
          target_doc_label?: string;
          schema_json?: Json;
          rules_json?: Json;
          is_system_default?: boolean;
          created_by?: string | null;
        };
        Update: {
          name?: string;
          description?: string;
          source_doc_label?: string;
          target_doc_label?: string;
          schema_json?: Json;
          rules_json?: Json;
        };
        Relationships: [];
      };
      verify_jobs: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          template_id: string | null;
          template_key: string;
          title: string;
          status:
            | 'queued'
            | 'extracting'
            | 'comparing'
            | 'needs_human_review'
            | 'approved'
            | 'rejected'
            | 'failed';
          source_document_id: string | null;
          target_document_id: string | null;
          source_document_title: string;
          target_document_title: string;
          source_extracted_json: Json | null;
          target_extracted_json: Json | null;
          overall_result:
            | 'pending'
            | 'passed'
            | 'passed_with_warnings'
            | 'discrepancies_found'
            | 'failed';
          requires_human_review: boolean;
          review_reason: string | null;
          ai_model_id: string | null;
          ai_confidence_summary: number | null;
          finding_counts_json: Json;
          reviewed_by: string | null;
          reviewed_at: string | null;
          review_notes: string | null;
          error_message: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          template_id?: string | null;
          template_key?: string;
          title: string;
          status?:
            | 'queued'
            | 'extracting'
            | 'comparing'
            | 'needs_human_review'
            | 'approved'
            | 'rejected'
            | 'failed';
          source_document_id?: string | null;
          target_document_id?: string | null;
          source_document_title: string;
          target_document_title: string;
          source_extracted_json?: Json | null;
          target_extracted_json?: Json | null;
          overall_result?:
            | 'pending'
            | 'passed'
            | 'passed_with_warnings'
            | 'discrepancies_found'
            | 'failed';
          requires_human_review?: boolean;
          review_reason?: string | null;
          ai_model_id?: string | null;
          ai_confidence_summary?: number | null;
          finding_counts_json?: Json;
          reviewed_by?: string | null;
          reviewed_at?: string | null;
          review_notes?: string | null;
          error_message?: string | null;
          created_by?: string | null;
        };
        Update: {
          status?:
            | 'queued'
            | 'extracting'
            | 'comparing'
            | 'needs_human_review'
            | 'approved'
            | 'rejected'
            | 'failed';
          source_extracted_json?: Json | null;
          target_extracted_json?: Json | null;
          overall_result?:
            | 'pending'
            | 'passed'
            | 'passed_with_warnings'
            | 'discrepancies_found'
            | 'failed';
          requires_human_review?: boolean;
          review_reason?: string | null;
          ai_model_id?: string | null;
          ai_confidence_summary?: number | null;
          finding_counts_json?: Json;
          reviewed_by?: string | null;
          reviewed_at?: string | null;
          review_notes?: string | null;
          error_message?: string | null;
        };
        Relationships: [];
      };
      verify_findings: {
        Row: {
          id: string;
          job_id: string;
          organization_id: string;
          workspace_id: string;
          rule_key: string;
          field_name: string;
          category:
            | 'mismatch'
            | 'missing_info'
            | 'inconsistency'
            | 'arithmetic'
            | 'low_confidence'
            | 'match';
          severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
          status: 'open' | 'accepted' | 'overridden' | 'resolved' | 'rejected';
          requires_human_review: boolean;
          title: string;
          description: string;
          source_value: string | null;
          target_value: string | null;
          expected_rule: string;
          ai_confidence: number | null;
          source_reference_json: Json | null;
          target_reference_json: Json | null;
          decided_by: string | null;
          decided_at: string | null;
          decision_note: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          job_id: string;
          organization_id: string;
          workspace_id: string;
          rule_key: string;
          field_name: string;
          category:
            | 'mismatch'
            | 'missing_info'
            | 'inconsistency'
            | 'arithmetic'
            | 'low_confidence'
            | 'match';
          severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
          status?: 'open' | 'accepted' | 'overridden' | 'resolved' | 'rejected';
          requires_human_review?: boolean;
          title: string;
          description: string;
          source_value?: string | null;
          target_value?: string | null;
          expected_rule: string;
          ai_confidence?: number | null;
          source_reference_json?: Json | null;
          target_reference_json?: Json | null;
          decided_by?: string | null;
          decided_at?: string | null;
          decision_note?: string | null;
        };
        Update: {
          status?: 'open' | 'accepted' | 'overridden' | 'resolved' | 'rejected';
          decided_by?: string | null;
          decided_at?: string | null;
          decision_note?: string | null;
        };
        Relationships: [];
      };
      verify_audit_logs: {
        Row: {
          id: string;
          job_id: string;
          finding_id: string | null;
          organization_id: string;
          workspace_id: string;
          actor_user_id: string | null;
          actor_name: string;
          event_type:
            | 'job_created'
            | 'extraction_completed'
            | 'comparison_completed'
            | 'finding_reviewed'
            | 'job_approved'
            | 'job_rejected'
            | 'job_failed';
          summary: string;
          details_json: Json;
          created_at: string;
        };
        Insert: {
          id?: string;
          job_id: string;
          finding_id?: string | null;
          organization_id: string;
          workspace_id: string;
          actor_user_id?: string | null;
          actor_name: string;
          event_type:
            | 'job_created'
            | 'extraction_completed'
            | 'comparison_completed'
            | 'finding_reviewed'
            | 'job_approved'
            | 'job_rejected'
            | 'job_failed';
          summary: string;
          details_json?: Json;
        };
        Update: never;
        Relationships: [];
      };
      ai_agents: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          key: string;
          name: string;
          role_type:
            | 'research'
            | 'knowledge'
            | 'operations'
            | 'finance'
            | 'verification'
            | 'reporting'
            | 'monitoring';
          module: 'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify';
          objective: string;
          model_config_json: Json;
          allowed_tools_json: Json;
          knowledge_permissions_json: Json;
          execution_limits_json: Json;
          approval_policy_json: Json;
          is_enabled: boolean;
          is_system_default: boolean;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          key: string;
          name: string;
          role_type:
            | 'research'
            | 'knowledge'
            | 'operations'
            | 'finance'
            | 'verification'
            | 'reporting'
            | 'monitoring';
          module: 'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify';
          objective: string;
          model_config_json?: Json;
          allowed_tools_json?: Json;
          knowledge_permissions_json?: Json;
          execution_limits_json?: Json;
          approval_policy_json?: Json;
          is_enabled?: boolean;
          is_system_default?: boolean;
          created_by?: string | null;
        };
        Update: {
          name?: string;
          objective?: string;
          model_config_json?: Json;
          allowed_tools_json?: Json;
          knowledge_permissions_json?: Json;
          execution_limits_json?: Json;
          approval_policy_json?: Json;
          is_enabled?: boolean;
        };
        Relationships: [];
      };
      ai_agent_runs: {
        Row: {
          id: string;
          agent_id: string;
          organization_id: string;
          workspace_id: string;
          triggered_by_user_id: string | null;
          triggered_by_name: string;
          flow_run_id: string | null;
          goal: string;
          status:
            | 'queued'
            | 'running'
            | 'waiting_approval'
            | 'completed'
            | 'failed'
            | 'limit_exceeded';
          provider: string;
          model_id: string;
          input_tokens: number;
          output_tokens: number;
          total_tokens: number;
          estimated_cost_usd: number;
          latency_ms: number;
          steps_used: number;
          tool_calls_used: number;
          output_json: Json | null;
          error_code: string | null;
          error_message: string | null;
          started_at: string | null;
          completed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          agent_id: string;
          organization_id: string;
          workspace_id: string;
          triggered_by_user_id?: string | null;
          triggered_by_name?: string;
          flow_run_id?: string | null;
          goal: string;
          status?:
            | 'queued'
            | 'running'
            | 'waiting_approval'
            | 'completed'
            | 'failed'
            | 'limit_exceeded';
          provider?: string;
          model_id: string;
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
          estimated_cost_usd?: number;
          latency_ms?: number;
          steps_used?: number;
          tool_calls_used?: number;
          output_json?: Json | null;
          error_code?: string | null;
          error_message?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
        };
        Update: {
          status?:
            | 'queued'
            | 'running'
            | 'waiting_approval'
            | 'completed'
            | 'failed'
            | 'limit_exceeded';
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
          estimated_cost_usd?: number;
          latency_ms?: number;
          steps_used?: number;
          tool_calls_used?: number;
          output_json?: Json | null;
          error_code?: string | null;
          error_message?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
        };
        Relationships: [];
      };
      ai_agent_tool_calls: {
        Row: {
          id: string;
          agent_run_id: string;
          agent_id: string;
          organization_id: string;
          workspace_id: string;
          tool_name: string;
          authorization_status: 'authorized' | 'denied' | 'pending_approval';
          execution_status: 'skipped' | 'pending_approval' | 'completed' | 'failed';
          arguments_json: Json;
          result_json: Json | null;
          error_message: string | null;
          duration_ms: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          agent_run_id: string;
          agent_id: string;
          organization_id: string;
          workspace_id: string;
          tool_name: string;
          authorization_status: 'authorized' | 'denied' | 'pending_approval';
          execution_status: 'skipped' | 'pending_approval' | 'completed' | 'failed';
          arguments_json?: Json;
          result_json?: Json | null;
          error_message?: string | null;
          duration_ms?: number;
        };
        Update: never;
        Relationships: [];
      };
      flow_workflows: {
        Row: {
          id: string;
          organization_id: string;
          workspace_id: string;
          key: string;
          name: string;
          description: string;
          category:
            | 'document_processing'
            | 'verification'
            | 'operations'
            | 'finance'
            | 'monitoring'
            | 'reporting';
          status: 'draft' | 'published' | 'archived';
          current_draft_version: number;
          published_version: number | null;
          published_version_id: string | null;
          template_key: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          workspace_id: string;
          key: string;
          name: string;
          description?: string;
          category?:
            | 'document_processing'
            | 'verification'
            | 'operations'
            | 'finance'
            | 'monitoring'
            | 'reporting';
          status?: 'draft' | 'published' | 'archived';
          current_draft_version?: number;
          published_version?: number | null;
          published_version_id?: string | null;
          template_key?: string | null;
          created_by?: string | null;
        };
        Update: {
          name?: string;
          description?: string;
          category?:
            | 'document_processing'
            | 'verification'
            | 'operations'
            | 'finance'
            | 'monitoring'
            | 'reporting';
          status?: 'draft' | 'published' | 'archived';
          current_draft_version?: number;
          published_version?: number | null;
          published_version_id?: string | null;
        };
        Relationships: [];
      };
      flow_workflow_versions: {
        Row: {
          id: string;
          workflow_id: string;
          organization_id: string;
          workspace_id: string;
          version_number: number;
          status: 'draft' | 'published' | 'archived';
          graph_json: Json;
          validation_summary_json: Json;
          change_note: string | null;
          published_at: string | null;
          published_by: string | null;
          created_by: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          workflow_id: string;
          organization_id: string;
          workspace_id: string;
          version_number: number;
          status?: 'draft' | 'published' | 'archived';
          graph_json: Json;
          validation_summary_json?: Json;
          change_note?: string | null;
          published_at?: string | null;
          published_by?: string | null;
          created_by?: string | null;
        };
        Update: {
          status?: 'draft' | 'published' | 'archived';
          published_at?: string | null;
          published_by?: string | null;
        };
        Relationships: [];
      };
      flow_runs: {
        Row: {
          id: string;
          workflow_id: string;
          workflow_version_id: string;
          organization_id: string;
          workspace_id: string;
          idempotency_key: string;
          trigger_type: 'manual_trigger' | 'document_uploaded_trigger';
          trigger_payload_json: Json;
          context_json: Json;
          status: 'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';
          current_node_id: string | null;
          pending_approval_id: string | null;
          attempt_count: number;
          max_retries: number;
          error_message: string | null;
          started_at: string | null;
          completed_at: string | null;
          triggered_by: string | null;
          triggered_by_name: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workflow_id: string;
          workflow_version_id: string;
          organization_id: string;
          workspace_id: string;
          idempotency_key: string;
          trigger_type: 'manual_trigger' | 'document_uploaded_trigger';
          trigger_payload_json?: Json;
          context_json?: Json;
          status?: 'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';
          current_node_id?: string | null;
          pending_approval_id?: string | null;
          attempt_count?: number;
          max_retries?: number;
          error_message?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
          triggered_by?: string | null;
          triggered_by_name?: string;
        };
        Update: {
          context_json?: Json;
          status?: 'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';
          current_node_id?: string | null;
          pending_approval_id?: string | null;
          attempt_count?: number;
          error_message?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
        };
        Relationships: [];
      };
      flow_run_steps: {
        Row: {
          id: string;
          run_id: string;
          workflow_id: string;
          organization_id: string;
          workspace_id: string;
          node_id: string;
          node_type: 'trigger' | 'action' | 'condition' | 'approval';
          node_label: string;
          sequence_number: number;
          status:
            | 'pending'
            | 'running'
            | 'retrying'
            | 'waiting_approval'
            | 'completed'
            | 'failed'
            | 'skipped';
          attempt_count: number;
          max_attempts: number;
          idempotency_token: string;
          input_json: Json;
          output_json: Json | null;
          branch_taken: string | null;
          error_message: string | null;
          next_retry_at: string | null;
          started_at: string | null;
          completed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          run_id: string;
          workflow_id: string;
          organization_id: string;
          workspace_id: string;
          node_id: string;
          node_type: 'trigger' | 'action' | 'condition' | 'approval';
          node_label: string;
          sequence_number: number;
          status?:
            | 'pending'
            | 'running'
            | 'retrying'
            | 'waiting_approval'
            | 'completed'
            | 'failed'
            | 'skipped';
          attempt_count?: number;
          max_attempts?: number;
          idempotency_token: string;
          input_json?: Json;
          output_json?: Json | null;
          branch_taken?: string | null;
          error_message?: string | null;
          next_retry_at?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
        };
        Update: {
          status?:
            | 'pending'
            | 'running'
            | 'retrying'
            | 'waiting_approval'
            | 'completed'
            | 'failed'
            | 'skipped';
          attempt_count?: number;
          input_json?: Json;
          output_json?: Json | null;
          branch_taken?: string | null;
          error_message?: string | null;
          next_retry_at?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
        };
        Relationships: [];
      };
      flow_approvals: {
        Row: {
          id: string;
          run_id: string;
          step_id: string;
          workflow_id: string;
          organization_id: string;
          workspace_id: string;
          node_id: string;
          title: string;
          summary: string;
          required_permission: string;
          status: 'pending' | 'approved' | 'rejected';
          requested_by: string | null;
          requested_by_name: string;
          decided_by: string | null;
          decided_by_name: string | null;
          decision_note: string | null;
          decided_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          run_id: string;
          step_id: string;
          workflow_id: string;
          organization_id: string;
          workspace_id: string;
          node_id: string;
          title: string;
          summary: string;
          required_permission?: string;
          status?: 'pending' | 'approved' | 'rejected';
          requested_by?: string | null;
          requested_by_name?: string;
          decided_by?: string | null;
          decided_by_name?: string | null;
          decision_note?: string | null;
          decided_at?: string | null;
        };
        Update: {
          status?: 'pending' | 'approved' | 'rejected';
          decided_by?: string | null;
          decided_by_name?: string | null;
          decision_note?: string | null;
          decided_at?: string | null;
        };
        Relationships: [];
      };
      demo_leads: {
        Row: {
          id: string;
          full_name: string;
          email: string;
          source: string;
          user_agent: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          full_name: string;
          email: string;
          source?: string;
          user_agent?: string | null;
          created_at?: string;
        };
        Update: {
          full_name?: string;
          email?: string;
          source?: string;
          user_agent?: string | null;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      match_vault_document_chunks: {
        Args: {
          p_organization_id: string;
          p_workspace_id: string;
          p_query_embedding: string;
          p_match_count?: number;
          p_match_threshold?: number;
          p_space_id?: string | null;
          p_document_ids?: string[] | null;
        };
        Returns: {
          chunk_id: string;
          document_id: string;
          version_id: string;
          space_id: string;
          document_title: string;
          file_name: string;
          chunk_index: number;
          page_or_section: string;
          content: string;
          similarity: number;
        }[];
      };
      seed_development_demo_data: {
        Args: {
          p_organization_id: string;
          p_workspace_id: string;
        };
        Returns: boolean;
      };
      clear_development_demo_data: {
        Args: {
          p_organization_id: string;
        };
        Returns: boolean;
      };
      create_organization_with_owner: {
        Args: {
          p_name: string;
          p_slug: string;
          p_account_type?: string;
          p_workspace_name?: string | null;
        };
        Returns: {
          organization_id: string;
          workspace_id: string;
          slug: string;
        }[];
      };
      create_org_workspace: {
        Args: {
          p_organization_id: string;
          p_name: string;
          p_description?: string | null;
        };
        Returns: {
          id: string;
          organization_id: string;
          name: string;
          slug: string;
          description: string | null;
          is_default: boolean;
        }[];
      };
      rename_org_workspace: {
        Args: {
          p_workspace_id: string;
          p_name: string;
          p_description?: string | null;
        };
        Returns: {
          id: string;
          organization_id: string;
          name: string;
          slug: string;
          description: string | null;
          is_default: boolean;
        }[];
      };
      manage_workspace_member: {
        Args: {
          p_workspace_id: string;
          p_target_user_id: string;
          p_role_key: string;
        };
        Returns: boolean;
      };
      remove_workspace_member: {
        Args: {
          p_workspace_id: string;
          p_target_user_id: string;
        };
        Returns: boolean;
      };
      create_organization_invitation: {
        Args: {
          p_organization_id: string;
          p_email: string;
          p_role_key: string;
          p_token_hash: string;
          p_workspace_id?: string | null;
          p_expires_in_hours?: number;
        };
        Returns: {
          id: string;
          organization_id: string;
          workspace_id: string | null;
          email: string;
          role_key: string;
          status: string;
          expires_at: string;
        }[];
      };
      revoke_organization_invitation: {
        Args: {
          p_invitation_id: string;
        };
        Returns: boolean;
      };
      get_invitation_preview: {
        Args: {
          p_raw_token: string;
        };
        Returns: {
          organization_name: string;
          workspace_name: string | null;
          role_name: string;
          role_key: string;
          invited_email_masked: string;
          status: string;
          expires_at: string;
        }[];
      };
      accept_organization_invitation: {
        Args: {
          p_raw_token: string;
        };
        Returns: {
          organization_id: string;
          workspace_id: string | null;
          role_key: string;
        }[];
      };
      update_organization_member_role: {
        Args: {
          p_organization_id: string;
          p_target_user_id: string;
          p_new_role_key: string;
        };
        Returns: boolean;
      };
      remove_organization_member: {
        Args: {
          p_organization_id: string;
          p_target_user_id: string;
        };
        Returns: boolean;
      };
      user_has_org_permission: {
        Args: {
          p_organization_id: string;
          p_permission_key: string;
        };
        Returns: boolean;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

export type PublicTableName = keyof Database['public']['Tables'];
export type TableRow<T extends PublicTableName> = Database['public']['Tables'][T]['Row'];
export type TableInsert<T extends PublicTableName> = Database['public']['Tables'][T]['Insert'];
export type TableUpdate<T extends PublicTableName> = Database['public']['Tables'][T]['Update'];
