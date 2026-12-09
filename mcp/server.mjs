#!/usr/bin/env node
// Launcher for the Studio MCP server that works from any working directory, so MCP clients can start it with
//   node /absolute/path/to/studio/mcp/server.mjs
// It registers tsx (from this repository's node_modules) and runs mcp/index.ts. Nothing is written to stdout here:
// stdout belongs to the MCP protocol.
import {register} from 'tsx/esm/api';

register();
// a computed specifier: TypeScript's checker does not try to resolve the .ts file itself
await import(new URL('./index.ts', import.meta.url).href);
