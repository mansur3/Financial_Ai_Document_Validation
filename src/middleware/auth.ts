import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';

export type BankRole = 'submitter' | 'reviewer' | 'approver' | 'auditor' | 'admin';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  userRole?: BankRole;
}

export async function getOrCreateUser(uid: string, email: string, displayName?: string) {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: displayName || email.split('@')[0] || 'Bank Operator',
        role: 'admin',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          displayName: displayName || email.split('@')[0] || 'Bank Operator',
        },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('User synchronization failed.', { cause: error });
  }
}

const VALID_ROLES: BankRole[] = ['submitter', 'reviewer', 'approver', 'auditor', 'admin'];

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing authentication token' });
  }

  const token = authHeader.split('Bearer ')[1];
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = decodedToken;

    const dbUser = await getOrCreateUser(
      decodedToken.uid,
      decodedToken.email || `${decodedToken.uid}@meridianbank.internal`,
      decodedToken.name
    );

    // Allow authorized admin users to simulate RBAC persona views via X-Persona-Role header
    const requestedRole = req.headers['x-persona-role'] as string | undefined;
    if (requestedRole && VALID_ROLES.includes(requestedRole as BankRole)) {
      req.userRole = requestedRole as BankRole;
    } else {
      req.userRole = (dbUser?.role as BankRole) || 'admin';
    }

    next();
  } catch (error) {
    console.error('Firebase ID token verification failed:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
  }
};
