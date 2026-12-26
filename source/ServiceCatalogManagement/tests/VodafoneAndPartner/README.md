# Vodafone and Partner Test Data — Service Catalog Management

Sample data for a **Service Catalog Management** component, and accounts to look at it with.

| File | Purpose |
|------|---------|
| `VodafoneAndPartner.postman_collection.json` | Creates both catalogs with their categories, candidates and specifications |
| `VodafoneAndPartner_Cleanup.postman_collection.json` | Deletes that data, matched by name, and leaves everything else |
| `accounts.mjs` | Creates an administrator, two Vodafone accounts and a partner account for the user interface |

## Data created

Each service below is one `ServiceCandidate` and one `ServiceSpecification` (the same name with "Specification" added). The two catalogs share no resources.

### Vodafone Service Catalog

Owned by `Vodafone` (`relatedParty.id` = `vodafone`).

| Category | Service | Status |
|---|---|---|
| Vodafone Mobile Services | Vodafone Mobile Voice | Active |
| Vodafone Mobile Services | Vodafone 5G Mobile Data | Active |
| Vodafone Mobile Services | Vodafone SMS Messaging | Active |
| Vodafone Mobile Services | Vodafone eSIM Activation | Active |
| Vodafone Mobile Services | Vodafone 3G Mobile Data | Retired |
| Vodafone IoT Services (under Vodafone Mobile Services) | Vodafone IoT SIM Connectivity | Active |
| Vodafone Broadband Services | Vodafone Fibre 100 Access | Active |
| Vodafone Broadband Services | Vodafone Fibre 900 Access | Active |
| Vodafone Broadband Services | Vodafone Managed Home Wi-Fi | Active |
| Vodafone Broadband Services | Vodafone Home and Mobile Bundle (bundle) | Active |

### Partner Service Catalog

Owned by `Example Partner Ltd` (`relatedParty.id` = `example-partner`).

| Category | Service | Status |
|---|---|---|
| Partner Security Services | Partner Endpoint Protection | Active |
| Partner Security Services | Partner Cloud Backup | Active |
| Partner Security Services | Partner Identity Monitoring | In test |
| Partner Entertainment Services | Partner Video Streaming | Active |
| Partner Entertainment Services | Partner Music Streaming | Active |
| Partner Entertainment Services | Partner Entertainment Bundle (bundle) | Active |
| Partner Device Care Services | Partner Screen Repair | Active |

## Telling the catalogs apart

- Every name starts with `Vodafone` or `Partner`.
- The component accepts `relatedParty` only on `ServiceCatalog`, so only the two catalogs carry an owner. The owner of any other resource comes from its links: catalog to category, category to candidate, candidate to specification.

The links run downwards only. A candidate has no `category` and a sub-category has no `parentId`, because adding those needs a PATCH, which does not work in `servicecatalogapi:1.0.0` (see below).

Speeds, sizes and other service details are in `description`, because `servicecatalogapi:1.0.0` does not accept the TMF633 `specCharacteristic` field on `ServiceSpecification`.

The owner is what [role-based access](../../README.md#role-based-access) uses. A role limited to the organization `example-partner` sees the partner catalog and everything in it, and nothing of Vodafone's.

## Running with Newman

```bash
npm install -g newman

# Load
newman run VodafoneAndPartner.postman_collection.json --env-var baseUrl=https://localhost/r1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4 --insecure

# Clean up
newman run VodafoneAndPartner_Cleanup.postman_collection.json --env-var baseUrl=https://localhost/r1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4 --insecure
```

Change `r1` in `baseUrl` to your Helm release name. `--insecure` is only needed for a self-signed certificate, such as on `localhost`.

### Cleanup needs `servicecatalogapi:1.0.1` or later

The cleanup needs DELETE, which returns 500 in `servicecatalogapi:1.0.0`. PATCH fails there too, and also stops the API process. Both work from `servicecatalogapi:1.0.1`, which chart 1.0.5 uses. With the older image, the only way to remove the data is directly in MongoDB.

### Loading again

Loading twice creates a second copy, because the component assigns the ids. Run the cleanup first.

In Postman, import the collection, set its `baseUrl` variable and run every request in order with the Collection Runner.

### When access is enforced

Both collections need the token of a role with `ReadWrite` on the four resources for all organizations (`*`). Set it as the collection variable `accessToken` in Postman, or pass `--env-var accessToken=<token>` to Newman. The [access control test data](../AccessControl/README.md) has such a role and user, `access-test-catalog-admin`.

That test data also has the cases that these catalogs do not: a specification that both organizations offer, a reference from one organization to the other, and a catalog without an owner.

## Accounts for the user interface

`accounts.mjs` sets up Keycloak for the [Service Catalog UI](../../../ServiceCatalogUI/README.md#sign-in). It creates the client that the interface signs in with, and these users. Each has a role with a permission set of the same name.

| User | Role | Can |
|---|---|---|
| `catalog-administrator` | `catalog-administrator` and the chart's `administratorRole` | See and change everything, including the permission sets |
| `vodafone-administrator` | `vodafone-administrator` | See and change the Vodafone catalog and what is in it, and create catalogs for Vodafone. Not permission sets |
| `vodafone-user` | `vodafone-viewer` | See the Vodafone catalog and what is in it |
| `partner-user` | `partner-viewer` | See the partner catalog and what is in it |

To create a catalog as `vodafone-administrator`, name its owner under **Related parties**: id `vodafone`, role `Owner`, referred type `Organization`. The component refuses it otherwise.

It needs Node.js 22 or later, and a component installed with `security.authorization.mode=enforce`:

```bash
export KEYCLOAK_ADMIN_PASSWORD=...
export NODE_TLS_REJECT_UNAUTHORIZED=0   # only for a self-signed certificate, such as on localhost
KEYCLOAK_URL=http://localhost:8083/auth PASSWORD_FILE=~/catalog-accounts.txt node accounts.mjs
```

| Setting | Default | Meaning |
|---|---|---|
| `PASSWORD_FILE` | required | File that the generated passwords are added to. Keep it outside the repository |
| `KEYCLOAK_URL` | required | Keycloak's address, including `/auth` if it has that path. The tokens must be issued for the component's `security.authorization.issuer` |
| `KEYCLOAK_ADMIN_PASSWORD` | required | Password of the user in `KEYCLOAK_ADMIN` (`admin`) |
| `KEYCLOAK_REALM` | `odari` | Realm |
| `COMPONENT_NAME` | `r1-servicecatalogmanagement` | `<release>-servicecatalogmanagement` |
| `BASE_URL` | `https://localhost` | Gateway address. `ROLES_URL` replaces the whole TMF672 address |
| `AUTHORIZATION_CLIENT_ID` | the component's name | Keycloak client that holds the component's roles |
| `ADMINISTRATOR_ROLE` | `permissionsAdministrator` | The chart's `security.authorization.administratorRole` |
| `UI_URL` | `http://localhost:8080` | Where browsers reach the interface |
| `UI_CLIENT_ID`, `UI_CLIENT_SECRET` | `service-catalog-ui`, none | The interface's client. With a secret it is confidential |

Running it again adds what is missing and leaves existing permission sets, users and passwords as they are. It updates the interface's client to the settings given. To remove an account, delete the user in Keycloak and the permission set in the interface.
