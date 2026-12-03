// TEST-ONLY VAPID key pair. NEVER use it for the deployed Worker.
//
// The automated tests, the local test servers and .dev.vars.example share this one
// throw-away pair, so that a test can check the server's signature with the public
// half. It is published in this repository, so anyone could sign push messages with
// it: the deployed Worker gets a pair of its own, generated once and kept secret (see
// README.md, "Deploying").

export const TEST_VAPID_PUBLIC_KEY = 'BGjEVeGIUNZOsqbyhCL0bvz2G8yn_4RvAXCV1WKthmpM30N99ysbFAv5zte8kOqJtPA19XTtskWmnBJRrJNe-Uo';
export const TEST_VAPID_PRIVATE_KEY = 'cI_PF-3Kb-HyesysfTcQPjXozv6uH1PIgjUAGAorlNU';

/** The `--var` values for a `wrangler dev` that has push notifications switched on. */
export const TEST_VAPID_VARS = {
  VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE_KEY,
};
