import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const valid: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5544/db',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:3100',
  TRUSTED_ORIGINS: 'https://a.example.com, https://b.example.com',
};

describe('loadEnv', () => {
  it('parses a valid environment with defaults', () => {
    const env = loadEnv(valid);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.DB_POOL_MAX).toBe(10);
    expect(env.TRUSTED_ORIGINS).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('lists every invalid variable in one error', () => {
    let message = '';
    try {
      loadEnv({ ...valid, DATABASE_URL: 'mysql://x', BETTER_AUTH_SECRET: 'short' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('BETTER_AUTH_SECRET');
  });

  it('falls back to the Supabase integration variables', () => {
    const env = loadEnv({
      ...valid,
      DATABASE_URL: undefined,
      POSTGRES_URL: 'postgres://u:p@pooler.example.com:6543/postgres?sslmode=require',
      POSTGRES_URL_NON_POOLING: 'postgres://u:p@pooler.example.com:5432/postgres?sslmode=require',
    });
    expect(env.DATABASE_URL).toBe(
      'postgres://u:p@pooler.example.com:6543/postgres?sslmode=require&uselibpqcompat=true',
    );
    expect(env.DATABASE_URL_UNPOOLED).toBe(
      'postgres://u:p@pooler.example.com:5432/postgres?sslmode=require&uselibpqcompat=true',
    );
  });

  it('prefers an explicit DATABASE_URL and leaves it untouched', () => {
    const env = loadEnv({ ...valid, POSTGRES_URL: 'postgres://other:p@example.com/db' });
    expect(env.DATABASE_URL).toBe(valid.DATABASE_URL);
    expect(env.DATABASE_URL_UNPOOLED).toBeUndefined();
  });

  it('on a Vercel preview signs in on the preview host, with no cookie domain', () => {
    const env = loadEnv({
      ...valid,
      NODE_ENV: 'production',
      BETTER_AUTH_URL: 'https://crm.kitstak.app',
      NEXT_PUBLIC_APP_URL: 'https://crm.kitstak.app',
      AUTH_COOKIE_DOMAIN: '.kitstak.app',
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'crm-a1b2c3d4e-kitstakllc.vercel.app',
      VERCEL_BRANCH_URL: 'crm-git-some-branch-kitstakllc.vercel.app',
    });
    expect(env.BETTER_AUTH_URL).toBe('https://crm-git-some-branch-kitstakllc.vercel.app');
    expect(env.NEXT_PUBLIC_APP_URL).toBe('https://crm-git-some-branch-kitstakllc.vercel.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBeUndefined();
    expect(env.TRUSTED_ORIGINS).toEqual([
      'https://a.example.com',
      'https://b.example.com',
      'https://crm-git-some-branch-kitstakllc.vercel.app',
      'https://crm-a1b2c3d4e-kitstakllc.vercel.app',
    ]);
  });

  it('keeps the production sign in settings on a production deployment', () => {
    const env = loadEnv({
      ...valid,
      NODE_ENV: 'production',
      BETTER_AUTH_URL: 'https://crm.kitstak.app',
      AUTH_COOKIE_DOMAIN: '.kitstak.app',
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_URL: 'crm-a1b2c3d4e-kitstakllc.vercel.app',
      VERCEL_BRANCH_URL: 'crm-git-main-kitstakllc.vercel.app',
    });
    expect(env.BETTER_AUTH_URL).toBe('https://crm.kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('keeps the settings in local development (no Vercel variables)', () => {
    const env = loadEnv({ ...valid, AUTH_COOKIE_DOMAIN: '.kitstak.app' });
    expect(env.BETTER_AUTH_URL).toBe('http://localhost:3100');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://a.example.com', 'https://b.example.com']);
  });
});
