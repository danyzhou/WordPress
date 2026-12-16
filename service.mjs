import { compute } from '@prisma/composer-prisma-cloud';
import nodeBuild from '@prisma/composer/node';
import { field, secretString } from '@prisma/composer/arktype';
import { type } from 'arktype';

// The WordPress service. It runs the repository's WordPress checkout on a
// PHP-in-WebAssembly runtime inside this Node process (see server.mjs), with
// the official SQLite integration plugin in place of MySQL.
export default compute({
  name: 'web',
  deps: {},
  input: type({
    // Salts every WordPress auth cookie, nonce and password hash pepper.
    wordpressSalt: secretString(),
    // The public origin visitors use, wired from serviceOrigin().
    siteUrl: field(type('string')),
  }),
  build: nodeBuild({
    module: import.meta.url,
    dir: './dist',
    entry: './server.mjs',
    dependencies: 'external',
  }),
});
