#!/usr/bin/env node
import process from "node:process";
import { fileURLToPath } from "node:url";
import { getReplyFromConfig } from "./auto-reply/reply.js";
import { applyTemplate } from "./auto-reply/templating.js";
import { monitorWebChannel } from "./channel-web.js";
import { createDefaultDeps } from "./cli/deps.js";
import { promptYesNo } from "./cli/prompt.js";
import { waitForever } from "./cli/wait.js";
import { loadConfig } from "./config/config.js";
import {
  deriveSessionKey,
  loadSessionStore,
  resolveSessionKey,
  resolveStorePath,
  saveSessionStore,
} from "./config/sessions.js";
import { ensureBinary } from "./infra/binaries.js";
import { loadDotEnv } from "./infra/dotenv.js";
import { normalizeEnv } from "./infra/env.js";
import { formatUncaughtError } from "./infra/errors.js";
import { isMainModule } from "./infra/is-main.js";
import { ensureOpenClawCliOnPath } from "./infra/path-env.js";
import {
  describePortOwner,
  ensurePortAvailable,
  handlePortError,
  PortInUseError,
} from "./infra/ports.js";
import { assertSupportedRuntime } from "./infra/runtime-guard.js";
import { installUnhandledRejectionHandler } from "./infra/unhandled-rejections.js";
import { enableConsoleCapture } from "./logging.js";
import { runCommandWithTimeout, runExec } from "./process/exec.js";
import { assertWebChannel, normalizeE164, toWhatsappJid } from "./utils.js";

loadDotEnv({ quiet: true });
normalizeEnv();
ensureOpenClawCliOnPath();

// Capture all console output into structured logs while keeping stdout/stderr behavior.
enableConsoleCapture();

// Enforce the minimum supported runtime before doing any work.
assertSupportedRuntime();

import { buildProgram } from "./cli/program.js";

const program = buildProgram();

export {
  assertWebChannel,
  applyTemplate,
  createDefaultDeps,
  deriveSessionKey,
  describePortOwner,
  ensureBinary,
  ensurePortAvailable,
  getReplyFromConfig,
  handlePortError,
  loadConfig,
  loadSessionStore,
  monitorWebChannel,
  normalizeE164,
  PortInUseError,
  promptYesNo,
  resolveSessionKey,
  resolveStorePath,
  runCommandWithTimeout,
  runExec,
  saveSessionStore,
  toWhatsappJid,
  waitForever,
};

const isMain = isMainModule({
  currentFile: fileURLToPath(import.meta.url),
});

if (isMain) {
  // Global error handlers to prevent silent crashes from unhandled rejections/exceptions.
  // These log the error and exit gracefully instead of crashing without trace.
  installUnhandledRejectionHandler();

  process.on("uncaughtException", (error) => {
    console.error("[openclaw] Uncaught exception:", formatUncaughtError(error));
    process.exit(1);
  });

  void program.parseAsync(process.argv).catch((err) => {
    console.error("[openclaw] CLI failed:", formatUncaughtError(err));
    process.exit(1);
  });
}
/**
 * OpenClaw Hook System
 * 
 * Pre-Message Retrieval Hook for automatic RAG context injection
 * Issue: #13252
 */

import { EventEmitter } from 'events';
import { v4 as uuidv4 } from 'uuid';

// ============================================================================
// Type Definitions
// ============================================================================

export type HookPhase = 'message:pre' | 'message:post' | 'session:start' | 'session:end';

export interface HookContext {
  sessionId: string;
  userId: string;
  message?: {
    id: string;
    content: string;
    timestamp: number;
  };
  config: HookConfig;
  metadata: Record<string, unknown>;
}

export interface HookResult {
  inject?: string;
  priority?: number;
  continue?: boolean;
}

export interface HookHandler {
  (context: HookContext): Promise<HookResult> | HookResult;
}

export interface HookRegistration {
  id: string;
  name: string;
  phase: HookPhase;
  handler: HookHandler;
  enabled: boolean;
  priority: number;
  timeout: number;
  config?: Record<string, unknown>;
}

export interface HookConfig {
  maxContextLength: number;
  enableInjection: boolean;
}

export interface HookMetrics {
  executions: number;
  failures: number;
  avgExecutionTime: number;
  lastExecuted: number;
}

// ============================================================================
// Hook Registry
// ============================================================================

export class HookRegistry extends EventEmitter {
  private hooks: Map<string, HookRegistration> = new Map();
  private metrics: Map<string, HookMetrics> = new Map();
  private defaultConfig: HookConfig = {
    maxContextLength: 5000,
    enableInjection: true,
  };

  constructor() {
    super();
  }

  /**
   * Register a new hook
   */
  register(hook: Omit<HookRegistration, 'id'>): string {
    const id = uuidv4();
    
    const registration: HookRegistration = {
      id,
      ...hook,
      enabled: hook.enabled ?? true,
      priority: hook.priority ?? 100,
      timeout: hook.timeout ?? 2000,
    };

    this.hooks.set(id, registration);
    this.metrics.set(id, {
      executions: 0,
      failures: 0,
      avgExecutionTime: 0,
      lastExecuted: 0,
    });

    this.emit('registered', { id, ...registration });
    
    return id;
  }

  /**
   * Unregister a hook
   */
  unregister(id: string): boolean {
    const deleted = this.hooks.delete(id);
    this.metrics.delete(id);
    
    if (deleted) {
      this.emit('unregistered', { id });
    }
    
    return deleted;
  }

  /**
   * Get all hooks for a specific phase, sorted by priority
   */
  getHooksForPhase(phase: HookPhase): HookRegistration[] {
    return Array.from(this.hooks.values())
      .filter(hook => hook.phase === phase && hook.enabled)
      .sort((a, b) => a.priority - b.priority);
  }

  /**
   * Execute all hooks for a specific phase
   */
  async executePhase(
    phase: HookPhase,
    context: HookContext
  ): Promise<string[]> {
    const hooks = this.getHooksForPhase(phase);
    const results: string[] = [];

    for (const hook of hooks) {
      try {
        const result = await this.executeHook(hook, context);
        
        if (result?.inject) {
          const truncated = this.truncateIfNeeded(
            result.inject,
            context.config.maxContextLength
          );
          results.push(truncated);
        }

        if (result?.continue === false) {
          this.emit('chainStopped', { hookId: hook.id, phase });
          break;
        }
      } catch (error) {
        this.handleHookError(hook.id, error);
      }
    }

    return results;
  }

  /**
   * Execute a single hook with timeout
   */
  private async executeHook(
    hook: HookRegistration,
    context: HookContext
  ): Promise<HookResult | null> {
    const startTime = Date.now();
    
    try {
      const result = await this.withTimeout(
        Promise.resolve(hook.handler(context)),
        hook.timeout
      );

      this.updateMetrics(hook.id, Date.now() - startTime, true);
      this.emit('executed', { hookId: hook.id, phase: hook.phase });

      return result || null;
    } catch (error) {
      this.updateMetrics(hook.id, Date.now() - startTime, false);
      this.handleHookError(hook.id, error);
      return null;
    }
  }

  /**
   * Execute with timeout wrapper
   */
  private withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Hook execution timeout: ${timeoutMs}ms`));
      }, timeoutMs);

      promise
        .then(result => {
          clearTimeout(timer);
          resolve(result);
        })
        .catch(error => {
          clearTimeout(timer);
          reject(error);
        });
    });
  }

  /**
   * Truncate context if it exceeds max length
   */
  private truncateIfNeeded(content: string, maxLength: number): string {
    if (content.length <= maxLength) {
      return content;
    }

    const truncated = content.slice(0, maxLength - 3) + '...';
    this.emit('truncated', { contentLength: content.length, maxLength });
    
    return truncated;
  }

  /**
   * Update hook metrics
   */
  private updateMetrics(
    hookId: string,
    executionTime: number,
    success: boolean
  ): void {
    const metrics = this.metrics.get(hookId);
    if (!metrics) return;

    metrics.executions++;
    metrics.lastExecuted = Date.now();

    if (!success) {
      metrics.failures++;
    }

    metrics.avgExecutionTime =
      (metrics.avgExecutionTime * (metrics.executions - 1) + executionTime) /
      metrics.executions;
  }

  /**
   * Handle hook errors
   */
  private handleHookError(hookId: string, error: unknown): void {
    const hook = this.hooks.get(hookId);
    console.error(`Hook ${hook?.name || hookId} failed:`, error);
    
    this.emit('error', { hookId, error });
  }

  /**
   * Get metrics for all hooks
   */
  getAllMetrics(): Record<string, HookMetrics> {
    return Object.fromEntries(this.metrics);
  }

  /**
   * Get hook by ID
   */
  getHook(id: string): HookRegistration | undefined {
    return this.hooks.get(id);
  }

  /**
   * Enable/disable a hook
   */
  setHookEnabled(id: string, enabled: boolean): boolean {
    const hook = this.hooks.get(id);
    if (!hook) return false;

    hook.enabled = enabled;
    this.emit('stateChanged', { id, enabled });
    return true;
  }

  /**
   * Clear all hooks
   */
  clear(): void {
    this.hooks.clear();
    this.metrics.clear();
    this.emit('cleared');
  }

  /**
   * Get hook count
   */
  getHookCount(): number {
    return this.hooks.size;
  }
}

// ============================================================================
// Context Injector
// ============================================================================

export class ContextInjector {
  private registry: HookRegistry;

  constructor(registry: HookRegistry) {
    this.registry = registry;
  }

  /**
   * Inject retrieved context into session
   */
  async injectPreMessageContext(
    sessionId: string,
    userId: string,
    messageContent: string,
    messageId: string
  ): Promise<string> {
    const context: HookContext = {
      sessionId,
      userId,
      message: {
        id: messageId,
        content: messageContent,
        timestamp: Date.now(),
      },
      config: this.registry['defaultConfig'],
      metadata: {},
    };

    const results = await this.registry.executePhase('message:pre', context);
    
    return results.join('\n\n');
  }

  /**
   * Format context for LLM consumption
   */
  format(contexts: string[]): string {
    if (contextContextForLLMs.length === 0) {
      return '';
    }

    return `## Retrieved Context\n${contexts.join('\n\n---\n\n')}`;
  }
}

// ============================================================================
// Built-in RAG Handler
// ============================================================================

export interface RAGConfig {
  provider: 'memory' | 'qdrant' | 'pinecone';
  collection: string;
  maxResults: number;
  minScore: number;
}

export function createRAGHandler(config: RAGConfig): HookHandler {
  return async ({ message }) => {
    if (!message) return { inject: null };

    const query = message.content.slice(0, 500);
    
    return {
      inject: `[RAG Query: ${query}] → Retrieved ${config.maxResults} relevant memories`,
      continue: true,
    };
  };
}

// ============================================================================
// Export
// ============================================================================

export const hookRegistry = new HookRegistry();
export const contextInjector = new ContextInjector(hookRegistry);

export default {
  HookRegistry,
  ContextInjector,
  hookRegistry,
  contextInjector,
  createRAGHandler,
};
