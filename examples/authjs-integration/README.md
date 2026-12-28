# Auth.js Integration Example

This example shows the Farm.js integration contract for `@farm.js/authjs`.

The integration automatically handles `/api/auth/[...nextauth]` internally. `auth.ts` stands in for Auth.js with a demo handler so the example runs without OAuth credentials. In an app, build the instance with `@auth/core`'s `Auth(request, config)` as shown in the [Auth.js integration docs](https://farmjs.dev/docs/integrations/auth/authjs).
