"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const server_1 = require("./api/websocket/server");
async function main() {
    const server = new server_1.WebSocketServer();
    await server.start(parseInt(process.env.PORT || '3000'));
}
main().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
});
