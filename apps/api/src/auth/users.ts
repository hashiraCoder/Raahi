import { randomBytes, timingSafeEqual } from 'node:crypto';
import scrypt from 'scrypt-js';
import type { Role } from '@raahi/contracts';

export interface DemoAccount {
  userId: string;
  username: string;
  role: Role;
  siteId?: string;
  salt: Uint8Array;
  hash: Uint8Array;
}

async function hashPassword(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const pwBytes = new TextEncoder().encode(password);
  return scrypt.scrypt(pwBytes, salt, 16384, 8, 1, 32);
}

export class UserDirectory {
  private readonly accounts = new Map<string, DemoAccount>();

  async init(env: NodeJS.ProcessEnv = process.env): Promise<void> {
    const specs: Array<{
      userId: string;
      username: string;
      role: Role;
      siteId?: string;
      pass: string;
    }> = [
      {
        userId: 'user-volunteer',
        username: 'volunteer',
        role: 'VOLUNTEER',
        pass: env.DEMO_VOLUNTEER_PASS || 'demo-volunteer-2026',
      },
      {
        userId: 'user-coordinator',
        username: 'coordinator',
        role: 'COORDINATOR',
        pass: env.DEMO_COORDINATOR_PASS || 'demo-coordinator-2026',
      },
      {
        userId: 'user-operator-d',
        username: 'operator_d',
        role: 'OPERATOR',
        siteId: 'D',
        pass: env.DEMO_OPERATOR_D_PASS || 'demo-operator-d-2026',
      },
      {
        userId: 'user-operator-e',
        username: 'operator_e',
        role: 'OPERATOR',
        siteId: 'E',
        pass: env.DEMO_OPERATOR_E_PASS || 'demo-operator-e-2026',
      },
    ];

    this.accounts.clear();
    for (const s of specs) {
      const salt = randomBytes(16);
      const hash = await hashPassword(s.pass, salt);
      this.accounts.set(s.username, {
        userId: s.userId,
        username: s.username,
        role: s.role,
        siteId: s.siteId,
        salt,
        hash,
      });
    }
  }

  async verify(username: string, password: string): Promise<DemoAccount | null> {
    const account = this.accounts.get(username);
    if (!account) return null;
    const candidate = await hashPassword(password, account.salt);
    if (candidate.length !== account.hash.length) return null;
    return timingSafeEqual(candidate, account.hash) ? account : null;
  }
}
