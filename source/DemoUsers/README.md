# Demo users

Eight users with realistic jobs, for showing what role-based access does across the components, and a ninth that loads the sample data. They match the organizations in the sample data: Vodafone (`vodafone`), Example Partner Ltd (`example-partner`) and Example MVNO Ltd (`example-mvno`).

| User | Service Catalog | Product Catalog | Orders | Product Inventory | Service Inventory |
|---|---|---|---|---|---|
| `vodafone-product-manager` | View | **Change** | – | – | – |
| `vodafone-service-designer` | **Change** | View | – | – | View |
| `vodafone-sales-agent` | – | View | **Change** | View | – |
| `vodafone-operations` | View | View | View | **Change** | **Change** |
| `partner-service-manager` | **Change** | – | – | – | View |
| `mvno-buyer` | – | View | **Change** | View | – |
| `group-auditor` | View | View | View | View | View |
| `security-administrator` | – | – | – | – | – |
| `catalog-administrator` | **Change** | **Change** | **Change** | **Change** | **Change** |

- **Change** includes viewing, and "–" is no access.
- The Vodafone, partner and MVNO users reach only the records of their own organization. `group-auditor` and `catalog-administrator` reach those of every organization.
- `security-administrator` and `catalog-administrator` manage the permission sets of every component. Nobody else can change those.
- `catalog-administrator` is for the Postman collections, and not for demos.

| Interface | Who can open it |
|---|---|
| Service Catalog | `vodafone-product-manager`, `vodafone-service-designer`, `vodafone-operations`, `partner-service-manager`, `group-auditor`, `security-administrator` |
| Product Catalog | `vodafone-product-manager`, `vodafone-service-designer`, `vodafone-sales-agent`, `vodafone-operations`, `mvno-buyer`, `group-auditor` |
| Product ordering | `vodafone-sales-agent`, `vodafone-operations`, `mvno-buyer`, `group-auditor` |
| Inventory | `vodafone-service-designer`, `vodafone-sales-agent`, `vodafone-operations`, `partner-service-manager`, `mvno-buyer`, `group-auditor` |

`catalog-administrator` can open them all.

## What to show

1. **One process, several jobs.** The service designer defines a service, the product manager sells it in a product, the sales agent orders that, and operations sees the new product in the inventory.
2. **Same screen, different data.** Open the Service Catalog as `vodafone-service-designer` and then as `partner-service-manager`, or Product ordering as `vodafone-sales-agent` and then as `mvno-buyer`.
3. **Separation of duties.** The security administrator gives access and cannot use it. The auditor sees everything and cannot change it.
4. **Access that changes while someone works.** Open Product ordering as `vodafone-sales-agent`, which shows no service catalog. As `security-administrator`, open the permission set `vodafone-sales-agent` in the Service Catalog interface and give it Read on the four catalog resources. Choose **Only these organizations** and add the ID `vodafone`: the form suggests no names, because the security administrator sees no catalogs. In at most a minute the sales agent can open the service catalog after reloading the page, without signing in again.

To place an order or create a catalog, name its owner under **Related parties**: the form has a button for each organization that it knows. The components refuse a record without an owner that the user's role covers.

Only the Service Catalog interface has a page for permission sets, and it shows those of the Service Catalog. The other four components have the same TMF672 API, but none of the interfaces shows it.

## Setting them up

You need Node.js 22 or later, and the components installed with `security.authorization.mode=enforce`. No packages are needed.

```bash
export KEYCLOAK_URL=http://localhost:8083/auth
export KEYCLOAK_ADMIN_PASSWORD=...
export NODE_TLS_REJECT_UNAUTHORIZED=0   # only for a self-signed certificate, such as on localhost
export UI_COMPONENT_NAMES=ui-servicecatalogui,ui-productcatalogui,ui-productordercaptureui,ui-inventoryui
PASSWORD_FILE=~/demo-users.txt node setup.mjs
node check.mjs
```

| Script | What it does |
|---|---|
| `setup.mjs` | Creates the users in Keycloak, a permission set for each in every component, and the roles that connect the two |
| `check.mjs` | Checks what each user can see and change in every component, with a record of each organization that it creates and deletes. It uses the roles that the user has, and needs no passwords |
| `users.mjs` | The users and their access. Change it to add a user or a role |

Run `setup.mjs` again after a demo. It puts the demo users' permission sets back as they are in `users.mjs`, and keeps existing users and passwords. It adds missing roles in Keycloak, and removes none that you added there. A `catalog-administrator` that already exists is left as it is, with its permission sets.

| Setting | Default | Meaning |
|---|---|---|
| `KEYCLOAK_URL` | required | Keycloak's address, including `/auth` if it has that path. The tokens must be issued for the components' `security.authorization.issuer` |
| `KEYCLOAK_ADMIN_PASSWORD` | required | Password of the user in `KEYCLOAK_ADMIN` (`admin`) |
| `PASSWORD_FILE` | required by `setup.mjs` | File that the generated passwords are added to. Keep it outside the repository |
| `KEYCLOAK_REALM` | `odari` | Realm of the Canvas |
| `BASE_URL` | `https://localhost` | Address of the Canvas's gateway |
| `COMPONENT_NAMES` | `sc1-servicecatalogmanagement`, `pc1-productcatalogmanagement`, `po1-productordercaptureandvalidation`, `pi1-productinventory`, `si1-serviceinventory` | The components, as `<release name>-<component name>`, separated by commas. List fewer if not all are installed |
| `UI_COMPONENT_NAMES` | none | The interfaces that people should be able to open, in the same form |
| `ADMINISTRATOR_ROLE` | `permissionsAdministrator` | `security.authorization.administratorRole` of the charts |

Every user has a role in every component, with an empty permission set where the table says "–". Such a role allows nothing. Without it, the user's token would not be meant for that component, and an interface that covers several components would report an error for it instead of leaving it out.

### A Service Catalog interface without the Canvas's sign-in

The Canvas sets up the sign-in of an interface that it publishes. For a [Service Catalog UI](../ServiceCatalogUI/README.md#sign-in) that runs in another way, `setup.mjs` can create the client that people sign in with:

| Setting | Default | Meaning |
|---|---|---|
| `UI_CLIENT_ID` | none | The client to create or update, such as `service-catalog-ui` |
| `UI_CLIENT_SECRET` | none | With a secret, the client is confidential |
| `UI_URL` | `http://localhost:8080` | Where browsers reach the interface |

## Sample data

Load it in this order, so that each finds what it refers to:

1. [Service Catalog](../ServiceCatalogManagement/tests/VodafoneAndPartner/README.md)
2. [Product Catalog](../ProductCatalog/tests/RetailandWholesale/README.md)
3. [Orders](../ProductOrderCaptureAndValidation/tests/RetailandWholesale/README.md), which also creates the products in the Product Inventory
4. [Service Inventory](../ServiceInventory/tests/VodafoneAndPartner/README.md)
