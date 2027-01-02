# Prepare one TRCA invitation on the isolated benchmark

This command is for the approved operator. Use only approved test identities in the isolated benchmark. It cannot create accounts or send messages. It leaves consent, ratings and entitlements to their own workflows.

1. Check the approved assignment, existing confirmed account and agreed UTC dates. Keep the pilot paused until its activation is authorized.
2. In a trusted, private operator session use a secret manager to supply the variables below. Do not put the values in command arguments, project files, chat or build logs.
3. Run the command from the trusted checkout with Node 24 and installed dependencies.

```sh
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types scripts/pilot-enrollment.ts
```

| Variable suffix after `PENPAL_PILOT_TEST_` | Meaning |
| --- | --- |
| PROJECT_REF | Isolated benchmark project reference. The command rejects other projects. |
| SECRET_KEY | Dedicated benchmark Supabase secret key. The command does not read the website’s key. |
| OWNER_ID and EMAIL | Approved participant’s existing Auth UUID and confirmed email. |
| COHORT | `trca-january` or `trca-february`. |
| OPENS_AT and CLOSES_AT | ISO timestamps in UTC ending in Z. The window must be ordered and not expired. |
| MODE | Omit for read-only preflight or use `check`. |

Preflight checks the [Auth record](https://supabase.com/docs/reference/javascript/auth-admin-getuserbyid) and verifies there is no prior enrollment, including withdrawal. It does not reserve a place.

Only after specific authorization to add the invitation, use `MODE=insert` with the same inputs and confirm in an interactive terminal. The command checks the account again and makes a single [insert](https://supabase.com/docs/reference/javascript/insert) of the owner, cohort and two dates. A duplicate cannot replace an invitation. On an uncertain response, check the original record privately before taking further action. Clear temporary settings when finished.
