# Access control in Product Inventory and Service Inventory

Two scripts for an installation of both components with `security.authorization.mode=enforce`. They need Node.js 18 or later, and no packages.

| Script | What it does |
|---|---|
| `accounts.mjs` | Creates three permission sets in each inventory, and gives the matching roles to the sample accounts. Running it again changes nothing |
| `check.mjs` | Signs in with each role, creates a record for each organization, checks what each role can see and change, and deletes the records |

| Role | Account | Access |
|---|---|---|
| `inventory-administrator` | `catalog-administrator` | Reads and changes the records of every organization, and manages the permission sets |
| `vodafone-viewer` | `vodafone-user` | Reads the records whose owner is `vodafone` |
| `partner-viewer` | `partner-user` | Reads the records whose owner is `example-partner` |

The accounts are the ones of the Service Catalog. If they do not exist, create them first with its [`accounts.mjs`](../../../ServiceCatalogManagement/tests/VodafoneAndPartner/README.md#accounts-for-the-user-interface).

```bash
export KEYCLOAK_URL=http://localhost:8083/auth
export KEYCLOAK_ADMIN_PASSWORD=...
export COMPONENT_NAMES=r1-productinventory,r1-serviceinventory
node accounts.mjs
node check.mjs
```

| Setting | Default | Explanation |
|---|---|---|
| `KEYCLOAK_URL` | | Address of Keycloak. It must give tokens with the `issuer` that the charts were installed with |
| `KEYCLOAK_ADMIN_PASSWORD` | | Password of the Keycloak administrator |
| `KEYCLOAK_ADMIN` | `admin` | Name of the Keycloak administrator |
| `KEYCLOAK_REALM` | `odari` | Realm of the Canvas |
| `COMPONENT_NAMES` | `r1-productinventory,r1-serviceinventory` | The components, as `<release name>-<component name>`. One is enough |
| `BASE_URL` | `https://localhost` | Address of the Canvas's gateway. Set `NODE_EXTRA_CA_CERTS` if its certificate is not trusted |
| `ADMINISTRATOR_ROLE` | `permissionsAdministrator` | `security.authorization.administratorRole` of the charts |
| `UI_COMPONENT_NAME` | | If set, `accounts.mjs` also gives the accounts the role `UI_ROLE` (`inventoryUIUser`) of this user interface |
