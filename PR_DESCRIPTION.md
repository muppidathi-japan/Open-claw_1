# Pre-Message Retrieval Hook - PR Description

## Issue
GitHub Issue: #13252 - Feature: Pre-message retrieval hook (message:pre) for automatic RAG

## Summary
Implements a hook system that enables automatic RAG context injection before LLM processing.

## Changes

### New Files
- `src/hooks/index.ts` - Core hook system implementation
- `tests/hooks.test.ts` - Unit tests

### Modified Files
- `src/session.ts` - Integrate hook execution before message processing

## Usage

### Register a RAG hook
```typescript
import { hookRegistry, createRAGHandler } from './src/hooks';

hookRegistry.register({
  name: 'memory-rag',
  phase: 'message:pre',
  handler: createRAGHandler({
    provider: 'memory',
    collection: 'default',
    maxResults: 5,
    minScore: 0.7,
  }),
  priority: 10,
  enabled: true,
});
```

### Custom hook handler
```typescript
hookRegistry.register({
  name: 'my-hook',
  phase: 'message:pre',
  handler: async ({ message, config }) => {
    const context = await queryVectorDB(message.content);
    return { inject: context };
  },
  priority: 100,
  enabled: true,
});
```

## Configuration
Add to `openclaw.json`:
```json
{
  "hooks": {
    "message:pre": {
      "enabled": true,
      "handlers": [
        {
          "name": "rag-handler",
          "path": "./hooks/rag.ts",
          "priority": 10,
          "timeout": 2000
        }
      ]
    }
  }
}
```

## Testing
```bash
npm test
```

## Breaking Changes
None.

## Backward Compatibility
This is a new feature, no breaking changes to existing functionality.
