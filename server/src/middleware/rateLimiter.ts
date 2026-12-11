import rateLimit from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';
import { config } from '../config/env.js';

export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 180,            // generous for multi-page thumbnails & interactive edits while preventing abuse
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many requests. Please wait a moment before trying again.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});

let activeRestorationJobs = 0;

export function restorationConcurrencyGuard(req: Request, res: Response, next: NextFunction): void {
  if (activeRestorationJobs >= config.limits.maxConcurrentRestorationJobs) {
    res.status(429).json({
      error: `Maximum concurrent background restoration jobs (${config.limits.maxConcurrentRestorationJobs}) reached. Please wait for current jobs to finish.`,
      code: 'CONCURRENT_RESTORATION_LIMIT',
      activeJobs: activeRestorationJobs,
      maxJobs: config.limits.maxConcurrentRestorationJobs,
    });
    return;
  }

  activeRestorationJobs++;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      activeRestorationJobs = Math.max(0, activeRestorationJobs - 1);
    }
  };

  res.on('finish', release);
  res.on('close', release);
  next();
}

export function getActiveRestorationJobs(): number {
  return activeRestorationJobs;
}

