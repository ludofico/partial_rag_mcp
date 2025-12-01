import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { logger } from './logger.js';
import { ServerParameters } from './types.js';

export interface BridgeConfigFile {
  mcpServers: {
    [key: string]: ServerParameters;
  };
  llm?: {
    model: string;
    baseUrl: string;
    apiKey?: string;
    temperature?: number;
    maxTokens?: number;
  };
  systemPrompt?: string;
}

const DEFAULT_CONFIG: BridgeConfigFile = {
  mcpServers: {
    filesystem: {
      command: process.platform === 'win32' 
        ? 'C:\\Program Files\\nodejs\\node.exe'
        : 'node',
      args: [
        path.join(os.homedir(), 'node_modules', '@modelcontextprotocol', 'server-filesystem', 'dist', 'index.js'),
        path.join(os.homedir(), 'bridgeworkspace')
      ],
      allowedDirectory: path.join(os.homedir(), 'bridgeworkspace')
    }
  },
  llm: {
    model: "gpt-oss",
    baseUrl: "http://localhost:11434/v1",
    apiKey: "ollama",
    temperature: 0.7,
    maxTokens: 1000
  },
  systemPrompt: "You are a helpful assistant that can use tools to help answer questions."
};

export async function loadBridgeConfig(): Promise<BridgeConfigFile> {
  // Change to look for config in the project directory
  const projectDir = path.resolve(__dirname, '..');
  const configPath = path.join(projectDir, 'bridge_config.json');
  
  try {
    const configData = await fs.readFile(configPath, 'utf-8');
    const config = JSON.parse(configData);
    logger.info(`Loaded bridge configuration from ${configPath}`);

    return {
      ...DEFAULT_CONFIG,
      ...config,
      mcpServers: {
        ...DEFAULT_CONFIG.mcpServers,
        ...config.mcpServers
      },
      llm: {
        ...DEFAULT_CONFIG.llm,
        ...config.llm
      }
    };
  } catch (error: any) {
    logger.warn(`Could not load bridge_config.json from ${configPath}, using defaults`);
    return DEFAULT_CONFIG;
  }
}