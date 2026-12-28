# Token Tests with Postman

Postman collections that get tokens from Keycloak and check how a running component processes them, in the catalog API (TMF633), the quality API (TMF657) and the permission API (TMF672). The rules they check are under [role-based access](../../README.md#role-based-access).

| File | Purpose |
|------|---------|
| `TokenTests.postman_collection.json` | The tests |
| `TokenTests_Cleanup.postman_collection.json` | Removes the two Keycloak clients that the tests add |
| `LocalCanvas.postman_environment.json` | Addresses for a component with the release name `sc1` on a local Canvas, and empty places for the passwords |

## Before you start

- The component is installed with `security.authorization.mode=enforce`.
- The [Vodafone and partner sample data](../VodafoneAndPartner/README.md) is loaded, and the [demo users](../../../EndToEndDemo/USERS.md) are set up. Their `setup.mjs` wrote the passwords to the file in `PASSWORD_FILE`. If you loaded the data before chart 1.0.12, run its cleanup collection and load it again, to add the service levels.

## Running in Postman

1. Import the three JSON files.
2. In **Settings > General**, turn off **SSL certificate verification** if the gateway has a self-signed certificate, such as on `localhost`.
3. Select the environment **Service Catalog - local Canvas** and fill in the values below.
4. Run **ServiceCatalog - Token Tests** in order with the Collection Runner. It takes about half a minute, 20 seconds of which are spent waiting for a token to expire.

| Variable | Value |
|---|---|
| `keycloakAdminPassword` | Password of the Keycloak administrator in `keycloakAdmin` |
| `administratorPassword`, `vodafonePassword`, `partnerPassword` | Passwords of `catalog-administrator`, `vodafone-product-manager` and `partner-service-manager` |
| `componentName` | `<release>-servicecatalogmanagement` |
| `gatewayUrl` | Address of the API gateway |
| `keycloakUrl` | Address of Keycloak, including `/auth` if it has that path. The tokens' issuer follows from it, so it must match the chart's `security.authorization.issuer` |

Fill in the passwords in Postman only. If you export the environment, do not commit a file that has them.

To send single requests, first send the ones in folders 1 and 2. The tokens are then in the collection's variables, and their claims in the Postman console. They last five minutes with Keycloak's default settings. After that, every request answers 401 until you send folder 2 again. To try another request, set its authorization to Bearer Token with `{{administratorToken}}`, `{{vodafoneToken}}` or `{{partnerToken}}`.

## What is tested

| Folder | Expected |
|---|---|
| 1. Prepare Keycloak | Adds the clients `service-catalog-postman` and `service-catalog-postman-expiry` |
| 2. Get tokens | A token for each account has the right issuer, audience and roles |
| 3. Tokens that must be refused | 401 from all three APIs without a token, and with altered roles, no signature, another audience, another realm, or an ID token |
| 4. A token that expires | 200 before it expires, and 401 after |
| 5. Catalog API as administrator | The entry point offers changes. Sees both catalogs, and creates a test catalog for Vodafone |
| 6. Catalog API as `vodafone-product-manager`, who can only view | Sees only Vodafone, gets 404 for the partner's catalog, and 403 for any change |
| 7. Catalog API as `partner-service-manager`, who can change the partner's catalog | The entry point offers changes. Sees only the partner, and gets 404 for Vodafone's catalogs, also when deleting one |
| 8. Catalog changes as administrator | Changes and deletes the test catalog |
| 9. Quality API | The entry point offers changes to the administrator and `partner-service-manager`. Each user sees only the service levels that its own organization's specifications use, and gets 404 for the other's. `vodafone-product-manager` gets 403 for any change. `partner-service-manager` creates, changes and deletes an objective of its own. A new objective that no specification uses is visible only to the administrator |
| 10. Permission API | The entry point offers changes to the administrator only. The two users read only the permission sets of their own roles, get 404 for another one and 403 for any change. Everything is allowed for the administrator |

The tests delete the catalog, the objectives and the permission set that they create, and change no other data.

The two clients let anyone who knows a user's password get a token without Keycloak's sign-in page, so use them only in a test realm. Run **ServiceCatalog - Token Tests Cleanup** when you are done. The next run of the tests adds them again.

## Running with Newman

```bash
newman run TokenTests.postman_collection.json -e LocalCanvas.postman_environment.json --insecure \
  --env-var keycloakAdminPassword=... --env-var administratorPassword=... \
  --env-var vodafonePassword=... --env-var partnerPassword=...
```

For more cases, such as users with several roles and roles that change, use the [access control test data](../AccessControl/README.md).
