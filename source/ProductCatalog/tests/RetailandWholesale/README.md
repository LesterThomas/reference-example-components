# Retail and Wholesale Test Data — Product Catalog Management

This folder contains Postman collections for loading and cleaning up sample test data in a **Product Catalog Management v4** (`pc1`) component instance.

The test data models a Vodafone scenario with two catalogs:

- **RedBrand** — consumer retail catalog containing Mobile and Broadband product offerings
- **MVNO** — wholesale catalog containing MVNO network access product offerings

## Collections

| File | Purpose |
|------|---------|
| `RetailandWholesale.postman_collection.json` | Creates all catalogs, categories, product specifications, prices, offerings, and permission specification sets |
| `RetailandWholesale_Cleanup.postman_collection.json` | Deletes **every** catalog, category, offering, price and specification in the component, and the two permission specification sets |
| `LocalCanvas.postman_environment.json` | Address of Keycloak on a local Canvas, and empty places for the passwords. Only needed when the component [checks tokens](#when-the-component-checks-tokens). The [Product Order Capture collections](../../../ProductOrderCaptureAndValidation/tests/RetailandWholesale/README.md) use it too |

## Data Created

### RedBrand Catalog
Owned by `Vodafone` (`relatedParty.id` = `vodafone`).

**Mobile category**
| Offering | Price |
|----------|-------|
| Unlimited Max SIM Only 24-month | £28/month |
| Unlimited Lite SIM Only 12-month | £18/month |
| Pay As You Go Starter | £1 one-off |

**Broadband category**
| Offering | Price |
|----------|-------|
| Fibre 100 Broadband | £27/month |
| Fibre 900 Pro Broadband | £38/month |
| Home Broadband + Mobile Bundle | £40/month |

### MVNO Catalog
Owned by `Example MVNO Ltd` (`relatedParty.id` = `example-mvno`), a fictional company.

**MVNO Wholesale category**
| Offering | Price |
|----------|-------|
| MVNO Data Access - Standard | £500/month |
| MVNO Voice Access - National | £0.005/minute |
| Full MVNE Managed Service | £2000/month |
| MVNO IoT Connectivity Pack | £2/SIM/month |

## Permission Specification Sets

One `PermissionSpecificationSet` is created per catalog via the `rolesAndPermissionsManagement/v5` API. Each gives the role with its name `ReadWrite` access, which includes reading, to what one organization owns:

| Set and role | Organization (`organizationId`) | Functions |
|---|---|---|
| `RedBrand` | `vodafone` | `Catalog`, `Category`, `ProductOffering`, `ProductSpecification`, `ProductOfferingPrice` |
| `MVNO` | `example-mvno` | The same |

The limit is the organization and not the catalog, so `RedBrand` also covers any other catalog that `vodafone` owns. The rules are under [role-based access](../../../../charts/ProductCatalog/README.md#role-based-access). The sets have an effect only when the component checks tokens, and for users who have the role `RedBrand` or `MVNO` on the component's Keycloak client.

## Prerequisites

- A running `pc1` ProductCatalog component instance (see `charts/ProductCatalog`)
- [Postman](https://www.postman.com/) desktop app or [Newman](https://github.com/postmanlabs/newman) CLI, version 6 or later

## Configuration

Both collections use these collection variables. Update them to point to your instance before running:

| Variable | Description | Default |
|----------|-------------|--------|
| `baseUrl` | Product Catalog Management v4 base URL | `https://localhost/pc1-productcatalogmanagement/tmf-api/productCatalogManagement/v4` |
| `permBaseUrl` | Roles and Permissions Management v5 base URL | `https://localhost/pc1-productcatalogmanagement/rolesAndPermissionsManagement/v5` |

If the component does not check tokens, you can also use its NodePorts. Find them with:
```bash
kubectl get svc pc1-prodcatapiv4 pc1-permissionspecapi -n components
```

### When the component checks tokens

With `security.authorization.mode=enforce`, every request needs a token. Folder **0. Get a token** of both collections gets one from Keycloak, and the other requests send it. Without an `administratorPassword` the folder is skipped, so a component that does not check tokens needs no environment.

Import `LocalCanvas.postman_environment.json`, select it, and fill in the two passwords. Do so in Postman only, and do not commit an exported environment that has them.

| Variable | Value | Default |
|----------|-------------|--------|
| `keycloakUrl` | Address of Keycloak, including `/auth` if it has that path. The tokens' issuer follows from it, so it must match the chart's `security.authorization.issuer` | `http://localhost:8083/auth` |
| `realm` | Realm of the Canvas | `odari` |
| `keycloakAdmin`, `keycloakAdminPassword` | Keycloak's administrator, who adds the client for the sign-in and removes it right after | `admin`, none |
| `administratorUser`, `administratorPassword` | The user who loads or deletes the data | `catalog-administrator`, none |

On the component's Keycloak client, that user needs:

- A role whose permission set has `ReadWrite` on `Catalog`, `Category`, `ProductOffering`, `ProductSpecification` and `ProductOfferingPrice` for all organizations (`*`).
- The role `permissionsAdministrator`, to create and delete the permission sets.

The token lasts five minutes with Keycloak's default settings. To send single requests after that, send folder 0 again first.

## Running with Postman

1. Import the collection file into Postman
2. Update the `baseUrl` and `permBaseUrl` collection variables to match your instance
3. If the component checks tokens, select the environment with the passwords
4. Open the **Collection Runner**, select all requests, and run them **in order**

## Running with Newman

### Install Newman

```bash
npm install -g newman
```

### Load test data

```bash
newman run RetailandWholesale.postman_collection.json --env-var baseUrl=https://localhost/pc1-productcatalogmanagement/tmf-api/productCatalogManagement/v4 --env-var permBaseUrl=https://localhost/pc1-productcatalogmanagement/rolesAndPermissionsManagement/v5 --insecure
```

### Clean up

> **Warning:** This deletes every catalog, category, offering, price and specification in the component, including those that this folder did not create. Of the permission specification sets, it deletes only `RedBrand` and `MVNO`, because the others give users their access.

```bash
newman run RetailandWholesale_Cleanup.postman_collection.json --env-var baseUrl=https://localhost/pc1-productcatalogmanagement/tmf-api/productCatalogManagement/v4 --env-var permBaseUrl=https://localhost/pc1-productcatalogmanagement/rolesAndPermissionsManagement/v5 --insecure
```

### With a token

Add these options to either command:

```bash
-e LocalCanvas.postman_environment.json --env-var keycloakAdminPassword=... --env-var administratorPassword=...
```

> **Note:** `--insecure` disables SSL certificate verification, which is required when using a self-signed certificate on `localhost`. Remove this flag if your instance uses a trusted certificate.

### Useful Newman flags

| Flag | Description |
|------|-------------|
| `--reporters cli,json` | Output results to console and save a JSON report |
| `--reporter-json-export results.json` | Path for the JSON report file (use with `--reporters cli,json`) |
| `--delay-request 200` | Add 200 ms between requests (useful if the API has rate limits) |
| `--bail` | Stop the run on the first test failure |
