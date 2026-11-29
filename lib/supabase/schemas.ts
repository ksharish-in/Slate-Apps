/**
 * Shared Zod validation schemas for Authentication, Organization Onboarding,
 * Workspace Management, and Invitations.
 */

import { z } from 'zod';
import { SLUG_REGEX } from './slug';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password must be at most 128 characters.')
  .refine((v) => /[A-Z]/.test(v), 'Password must contain at least one uppercase letter.')
  .refine((v) => /[a-z]/.test(v), 'Password must contain at least one lowercase letter.')
  .refine((v) => /[0-9]/.test(v), 'Password must contain at least one number.');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address.')
  .max(254, 'Email address is too long.');

export const signupSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name.').max(100),
  email: emailSchema,
  password: passwordSchema,
  next: z.string().optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.').max(128),
});

export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

export const resetPasswordSchema = z.object({
  password: passwordSchema,
});

export const resendVerificationSchema = z.object({
  email: emailSchema,
});

export const onboardingSchema = z.object({
  accountType: z.enum(['individual', 'business']),
  organizationName: z.string().trim().min(2, 'Name must be at least 2 characters.').max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG_REGEX, 'Slug must be 3-63 lowercase letters, numbers, or hyphens.')
    .optional()
    .or(z.literal('')),
  workspaceName: z.string().trim().min(2).max(120).optional().or(z.literal('')),
});

export const switchContextSchema = z.object({
  organizationId: z.string().uuid('Invalid organization ID.'),
  workspaceId: z.string().uuid('Invalid workspace ID.').optional().nullable(),
});

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2, 'Workspace name must be at least 2 characters.').max(120),
  description: z.string().trim().max(280).optional().nullable(),
});

export const renameWorkspaceSchema = z.object({
  name: z.string().trim().min(2, 'Workspace name must be at least 2 characters.').max(120),
  description: z.string().trim().max(280).optional().nullable(),
});

export const ASSIGNABLE_WORKSPACE_ROLES = ['admin', 'analyst', 'member', 'viewer'] as const;
export const ASSIGNABLE_ORG_ROLES = ['owner', 'admin', 'analyst', 'member', 'viewer'] as const;
export const INVITABLE_ROLES = ['admin', 'analyst', 'member', 'viewer'] as const;

export const manageWorkspaceMemberSchema = z.object({
  userId: z.string().uuid('Invalid user ID.'),
  roleKey: z.enum(ASSIGNABLE_WORKSPACE_ROLES),
});

export const updateOrgMemberRoleSchema = z.object({
  roleKey: z.enum(ASSIGNABLE_ORG_ROLES),
});

export const createInvitationSchema = z.object({
  email: emailSchema,
  roleKey: z.enum(INVITABLE_ROLES),
  workspaceId: z.string().uuid().optional().nullable(),
});

export const acceptInvitationSchema = z.object({
  token: z.string().trim().min(16, 'Invalid invitation token.').max(256),
});
