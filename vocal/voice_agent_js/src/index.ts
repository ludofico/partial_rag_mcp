// Load environment variables first
import 'dotenv/config';

import { WebSocketServer } from './api/websocket/server';

async function main() {
    const server = new WebSocketServer();
    await server.start(parseInt(process.env.PORT || '3000'));
}

main().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
});
