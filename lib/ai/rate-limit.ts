/**
 * Sensible Rate Limiting & Usage Controls for Slate AI Core.
 * Enforces sliding-window request limits per user and per organization, plus daily
 * organization token budgets to prevent abuse or runaway provider bills.
 */

import { AiCoreError } from './errors';

export interface RateLimitConfig {
  userRequestsPerMinute: number;
  orgRequestsPerMinute: number;
  orgDailyTokenLimit: number;
  windowMs: number;
}

export interface RateLimitSnapshot {
  userRemainingPerMinute: number;
  orgRemainingPerMinute: number;
  userLimitPerMinute: number;
  orgLimitPerMinute: number;
  orgDailyTokenLimit: number;
}

export const DEFAULT_RATE_LIMIT_CONFIG: RateLimitConfig = {
  userRequestsPerMinute: 15,
  orgRequestsPerMinute: 60,
  orgDailyTokenLimit: 500_000,
  windowMs: 60_000,
};

export class AiRateLimiter {
  private readonly config: RateLimitConfig;
  private readonly userWindows = new Map<string, number[]>();
  private readonly orgWindows = new Map<string, number[]>();

  constructor(config: Partial<RateLimitConfig> = {}) {
    this.config = { ...DEFAULT_RATE_LIMIT_CONFIG, ...config };
  }

  private prune(timestamps: number[], now: number): number[] {
    const cutoff = now - this.config.windowMs;
    return timestamps.filter((t) => t > cutoff);
  }

  public checkAndConsume(params: {
    userId: string;
    organizationId: string;
    orgTokensUsedToday?: number;
    now?: number;
  }): RateLimitSnapshot {
    const now = params.now ?? Date.now();

    if (
      typeof params.orgTokensUsedToday === 'number' &&
      params.orgTokensUsedToday >= this.config.orgDailyTokenLimit
    ) {
      throw new AiCoreError({
        code: 'RATE_LIMITED',
        message: `Organization daily AI token budget (${this.config.orgDailyTokenLimit}) reached.`,
        publicMessage:
          'This organization has reached its daily AI token usage budget. Limits reset every 24 hours.',
        retryAfterSeconds: 3600,
      });
    }

    const userKey = `${params.organizationId}:${params.userId}`;
    const userStamps = this.prune(this.userWindows.get(userKey) ?? [], now);
    if (userStamps.length >= this.config.userRequestsPerMinute) {
      const oldest = userStamps[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.config.windowMs - now) / 1000),
      );
      throw new AiCoreError({
        code: 'RATE_LIMITED',
        message: 'User per-minute AI rate limit exceeded.',
        publicMessage: `You have reached the rate limit of ${this.config.userRequestsPerMinute} AI requests per minute. Please wait ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      });
    }

    const orgStamps = this.prune(this.orgWindows.get(params.organizationId) ?? [], now);
    if (orgStamps.length >= this.config.orgRequestsPerMinute) {
      const oldest = orgStamps[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.config.windowMs - now) / 1000),
      );
      throw new AiCoreError({
        code: 'RATE_LIMITED',
        message: 'Organization per-minute AI rate limit exceeded.',
        publicMessage: `Organization AI request rate limit reached. Please retry in ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      });
    }

    userStamps.push(now);
    orgStamps.push(now);
    this.userWindows.set(userKey, userStamps);
    this.orgWindows.set(params.organizationId, orgStamps);

    return {
      userRemainingPerMinute: Math.max(0, this.config.userRequestsPerMinute - userStamps.length),
      orgRemainingPerMinute: Math.max(0, this.config.orgRequestsPerMinute - orgStamps.length),
      userLimitPerMinute: this.config.userRequestsPerMinute,
      orgLimitPerMinute: this.config.orgRequestsPerMinute,
      orgDailyTokenLimit: this.config.orgDailyTokenLimit,
    };
  }

  public peek(params: { userId: string; organizationId: string; now?: number }): RateLimitSnapshot {
    const now = params.now ?? Date.now();
    const userKey = `${params.organizationId}:${params.userId}`;
    const userStamps = this.prune(this.userWindows.get(userKey) ?? [], now);
    const orgStamps = this.prune(this.orgWindows.get(params.organizationId) ?? [], now);

    return {
      userRemainingPerMinute: Math.max(0, this.config.userRequestsPerMinute - userStamps.length),
      orgRemainingPerMinute: Math.max(0, this.config.orgRequestsPerMinute - orgStamps.length),
      userLimitPerMinute: this.config.userRequestsPerMinute,
      orgLimitPerMinute: this.config.orgRequestsPerMinute,
      orgDailyTokenLimit: this.config.orgDailyTokenLimit,
    };
  }
}

export const defaultAiRateLimiter = new AiRateLimiter();
