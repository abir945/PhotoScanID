import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import crypto from 'crypto';
import { config } from '../config/env.js';
import { StoredDocumentSession } from '../types/index.js';

const TMP_DIR = path.resolve(process.cwd(), 'tmp');

// Ensure tmp directory exists on startup
if (!fsSync.existsSync(TMP_DIR)) {
  fsSync.mkdirSync(TMP_DIR, { recursive: true });
}

const sessions = new Map<string, StoredDocumentSession>();

export function sanitizeFilename(filename: string): string {
  // path.basename strips any directory traversal sequences
  const base = path.basename(filename)
    // Replace double-dots to prevent any residual traversal after basename
    .replace(/\.\./g, '_');
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_{2,}/g, '_')
    .slice(0, 120);
  return cleaned || 'document';
}

export function generateFileId(): string {
  return crypto.randomUUID();
}

export function getTempDir(): string {
  return TMP_DIR;
}

export function registerSession(session: StoredDocumentSession): void {
  sessions.set(session.fileId, session);
}

export function getSession(fileId: string): StoredDocumentSession | undefined {
  const session = sessions.get(fileId);
  if (session) {
    session.lastAccessedAt = Date.now();
  }
  return session;
}

export async function deleteSession(fileId: string): Promise<void> {
  const session = sessions.get(fileId);
  if (!session) return;
  sessions.delete(fileId);
  try {
    await fs.unlink(session.filePath);
  } catch {
    // Ignore if already deleted
  }
  // Also delete any associated rendered page cache files
  try {
    const files = await fs.readdir(TMP_DIR);
    for (const f of files) {
      if (f.startsWith(`${fileId}_`)) {
        await fs.unlink(path.join(TMP_DIR, f)).catch(() => {});
      }
    }
  } catch {
    // Ignore
  }
}

export async function cleanupExpiredSessions(): Promise<number> {
  const now = Date.now();
  const ttlMs = config.limits.tempFileTtlMinutes * 60 * 1000;
  let removed = 0;

  for (const [fileId, session] of sessions.entries()) {
    if (now - session.lastAccessedAt > ttlMs) {
      await deleteSession(fileId);
      removed++;
    }
  }

  // Also sweep orphaned files in tmp directory older than TTL (skip subdirectories)
  try {
    const files = await fs.readdir(TMP_DIR);
    for (const file of files) {
      const fullPath = path.join(TMP_DIR, file);
      try {
        const stat = await fs.stat(fullPath);
        // Skip subdirectories (e.g. font-cache/) — only clean loose files
        if (stat.isDirectory()) continue;
        if (now - stat.mtimeMs > ttlMs) {
          await fs.unlink(fullPath);
          removed++;
        }
      } catch {
        // Ignore
      }
    }
  } catch {
    // Ignore
  }

  return removed;
}

// Run janitor every 5 minutes
const janitorInterval = setInterval(() => {
  cleanupExpiredSessions().catch(() => {});
}, 5 * 60 * 1000);
janitorInterval.unref();

