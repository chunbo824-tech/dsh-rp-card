import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { makeMcpServer } from './server.js';
await makeMcpServer().connect(new StdioServerTransport());
