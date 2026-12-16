import { appRoot } from '@prisma/composer';
import { serviceOrigin, variable } from '@prisma/composer-prisma-cloud';
import web from './service.mjs';

export default appRoot('wordpress', ({ provision }) => {
  const wordpressSalt = provision(variable.secret({ name: 'WORDPRESS_SALT' })); // Salts WordPress auth cookies and nonces.
  provision(web, {
    input: {
      wordpressSalt,
      siteUrl: serviceOrigin('wordpress.web'),
    },
  });
});
