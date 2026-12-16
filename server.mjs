import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadNodeRuntime, createNodeFsMountHandler } from '@php-wasm/node';
import { ProcessIdAllocator } from '@php-wasm/universal';
import { bootRequestHandler, bootWordPress } from '@wp-playground/wordpress';
import service from './service.mjs';

const input = service.input();
const port = service.port();
service.load();

// The single platform secret: every WordPress key and salt is derived from it.
const salt = input.wordpressSalt.expose();
const siteUrl = input.siteUrl;

const here = path.dirname(fileURLToPath(import.meta.url));
const wpConfigPath = path.join(here, 'wp-config.php');
const PHP_VERSION = '8.3';

function derive(label) {
  return crypto.createHash('sha256').update(`${salt}:${label}`).digest('hex');
}

// WordPress needs a wp-config.php to boot. Generate one at boot when the
// repository has none (a real WordPress checkout keeps wp-config.php out of
// version control). Keys and salts come from the platform secret, never from
// the repository.
if (!fs.existsSync(wpConfigPath)) {
  const keys = {
    AUTH_KEY: derive('AUTH_KEY'),
    SECURE_AUTH_KEY: derive('SECURE_AUTH_KEY'),
    LOGGED_IN_KEY: derive('LOGGED_IN_KEY'),
    NONCE_KEY: derive('NONCE_KEY'),
    AUTH_SALT: derive('AUTH_SALT'),
    SECURE_AUTH_SALT: derive('SECURE_AUTH_SALT'),
    LOGGED_IN_SALT: derive('LOGGED_IN_SALT'),
    NONCE_SALT: derive('NONCE_SALT'),
  };
  const keysPhp = Object.entries(keys)
    .map(([name, value]) => `define( '${name}', '${value}' );`)
    .join('\n');
  try {
    fs.writeFileSync(
      wpConfigPath,
      `<?php
// Generated at boot by the Compute service entry. Do not commit.
define( 'DB_NAME', 'wordpress' );
define( 'DB_USER', 'wordpress' );
define( 'DB_PASSWORD', 'wordpress' );
define( 'DB_HOST', 'localhost' );
define( 'DB_CHARSET', 'utf8mb4' );
define( 'DB_COLLATE', '' );
${keysPhp}
$table_prefix = 'wp_';
define( 'WP_DEBUG', false );
if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}
require_once ABSPATH . 'wp-settings.php';
`,
    );
  } catch (error) {
    // A read-only filesystem cannot hold wp-config.php; WordPress falls back
    // to its own setup wizard, which still serves.
    console.error('Could not write wp-config.php:', error.message);
  }
}

const sqliteZip = fs.readFileSync(
  path.join(here, 'sqlite-integration-plugin.zip'),
);

const processIds = new ProcessIdAllocator();

const handler = await bootRequestHandler({
  siteUrl,
  documentRoot: '/wordpress',
  phpVersion: PHP_VERSION,
  maxPhpInstances: 1,
  sapiName: 'cli',
  cookieStore: false,
  createPhpRuntime: async () =>
    loadNodeRuntime(PHP_VERSION, {
      emscriptenOptions: { processId: processIds.claim() },
    }),
  onPHPInstanceCreated: async (php) => {
    await php.mount(
      '/wordpress',
      createNodeFsMountHandler(here, { followSymlinks: false }),
    );
  },
});

await bootWordPress(handler, {
  siteUrl,
  phpVersion: PHP_VERSION,
  wordpressInstallMode: 'install-from-existing-files-if-needed',
  sqliteIntegrationPluginZip: new File([sqliteZip], 'sqlite-integration-plugin.zip'),
});

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const headers = {};
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    headers[req.rawHeaders[i].toLowerCase()] = req.rawHeaders[i + 1];
  }
  try {
    const response = await handler.request({
      url: req.url,
      method: req.method,
      headers,
      body: body.length > 0 ? body : undefined,
    });
    const payload = Buffer.from(
      response.bytes ?? new TextEncoder().encode(response.text ?? ''),
    );
    res.statusCode = response.httpStatusCode;
    for (const [name, value] of Object.entries(response.headers ?? {})) {
      const lower = name.toLowerCase();
      if (lower === 'transfer-encoding' || lower === 'content-length') {
        continue;
      }
      for (const entry of Array.isArray(value) ? value : [value]) {
        res.setHeader(name, entry);
      }
    }
    res.end(payload);
  } catch (error) {
    console.error('Request failed:', error);
    res.statusCode = 500;
    res.end('Internal error');
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`WordPress listening on ${siteUrl} (port ${port})`);
});
