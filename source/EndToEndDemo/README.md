# End-to-end demo

This demo shows how ODA Components control who can see and do what. It uses five components and their user interfaces on one ODA Canvas, with users who have different jobs.

| Part | What it shows | Where |
|---|---|---|
| [1. Service Catalog](#part-1-the-service-catalog) | How a user signs in, and how a component checks the token of every API call and returns only what the roles in it allow. First in the interface, then the same in Postman | https://ui.localhost/scui-servicecatalogui/ui/ |
| [2. Product Catalog](#part-2-the-product-catalog) | One interface over two components. A sales agent sees products. Operations also sees the services behind them | https://ui.localhost/pcui-productcatalogui/ui/ |
| [3. Product ordering](#part-3-product-ordering) | A component that calls two others with a token of its own, and the roles that this needs | https://ui.localhost/poui-productordercaptureui/ui/ |

The full demo takes about 30 minutes. [Set it up](#set-up-the-demo) before you start.

![The users, the interfaces, the components and Keycloak, and whose token each call has](diagrams/overview.svg)

The components and interfaces work with any identity provider that follows OpenID Connect. This demo uses Keycloak, which the reference Canvas comes with. The scripts and the Postman collection create users and roles there, so they only work with Keycloak.

There is also an Inventory interface (https://ui.localhost/iui-inventoryui/ui/). The demo does not need it, but it shows the products that Part 3 creates.

## Who is who

| User | Organization | Service Catalog | Product Catalog | Orders | Product Inventory |
|---|---|---|---|---|---|
| `vodafone-service-designer` | Vodafone | **Change** | View | – | – |
| `partner-service-manager` | Example Partner Ltd | **Change** | – | – | – |
| `vodafone-sales-agent` | Vodafone | – | View | **Change** | View |
| `vodafone-operations` | Vodafone | View | View | View | **Change** |

Each sees only the records of their own organization. "–" is no access. [USERS.md](USERS.md) lists all the users, and what else you can show with them.

## Part 1: The Service Catalog

### Sign in

Open https://ui.localhost/scui-servicecatalogui/ui/. The interface shows nothing until you sign in.

![The Service Catalog interface before sign-in](images/service-catalog-sign-in.png)

Choose **Sign in**. The browser goes to Keycloak, so the interface never sees the password. Sign in as `vodafone-service-designer`.

![The sign-in page of Keycloak](images/keycloak-sign-in.png)

The interface shows the catalog of Vodafone. The user's name is at the bottom of the menu.

![The Service Catalog as the Vodafone service designer](images/service-catalog-vodafone.png)

What happened (OpenID Connect, authorization code flow with PKCE):

![The steps of signing in, from the browser through Keycloak to the first API call](diagrams/sign-in.svg)

### Look at the calls and the token

Choose **Service catalogs** in the menu, then **Show API log**. The log lists every call that the interface made for this user: first two to the identity provider, which is Keycloak here, and then the ones to the component.

![The API log of the Service Catalog interface](images/api-log.png)

Point at **Token 1 expires in …** to see what the token says.

![The header and the first claims of the token](images/api-log-token.png)

Scroll down in it to `resource_access`, which has the roles. This claim is particular to Keycloak. Another provider may use `roles`, for example, and the Canvas tells each component and interface which claim to read.

![The roles in the token](images/api-log-roles.png)

An access token is a JSON Web Token (JWT). It has three parts, separated by dots: a header, the claims, and a signature by Keycloak. Anyone who has the token can read the first two. Nobody can change them without breaking the signature.

```text
eyJhbGciOiJSUzI1NiIs…  .  eyJleHAiOjE3OTg0NjA4…  .  kX3vQ…
        header                    claims            signature
```

```json
{
  "alg": "RS256",
  "typ": "JWT",
  "kid": "rcVSV1h5ESsR5ebhXYQgWwI-3Mwc38kYCewx9PlHDVA"
}
```

```json
{
  "iss": "http://localhost:8083/auth/realms/odari",
  "iat": 1798460589,
  "exp": 1798460889,
  "aud": ["sc1-servicecatalogmanagement", "scui-servicecatalogui"],
  "azp": "scui-servicecatalogui-ui",
  "preferred_username": "vodafone-service-designer",
  "resource_access": {
    "sc1-servicecatalogmanagement": { "roles": ["vodafone-service-designer"] },
    "scui-servicecatalogui": { "roles": ["catalogUIUser"] }
  }
}
```

| Field | Meaning | What the component does with it |
|---|---|---|
| `kid` | The key of Keycloak that signed the token | Gets that public key from Keycloak, and checks the signature |
| `iss` | Who issued the token | Must be the Keycloak realm of this Canvas |
| `exp`, `iat` | When it expires and was issued, 5 minutes apart | Refuses it after `exp` |
| `aud` | Who the token is meant for | Must contain the component's own name |
| `azp` | The application that asked for it | Writes it to its log |
| `preferred_username` | The user | Nothing. Access depends on roles only |
| `resource_access` | The user's roles, for each component | Uses the roles under its own name, and ignores the rest |

This user also has a role in the Product Catalog, but the token does not say so. Each interface gets tokens for the components that it calls, and for itself. The Service Catalog interface only calls `sc1`, so nobody can use its tokens anywhere else. By default, Keycloak puts all of a user's roles in every token. `setup.mjs` [turns that off](#which-components-a-token-is-for) for the interfaces.

The token names roles, not permissions. What a role allows is in the component, as a TMF672 permission set. Choose **Permission sets** in the menu to see them.

![A permission set in the Service Catalog](images/permission-set.png)

This is part of the permission set for `vodafone-service-designer`. It says: change service catalogs, but only those of Vodafone.

```json
{
  "@type": "PermissionSpecificationSet",
  "name": "vodafone-service-designer",
  "involvementRole": "vodafone-service-designer",
  "permissionSpecification": [
    {
      "@type": "PermissionSpecification",
      "name": "vodafone-service-designer:ServiceCatalog:ReadWrite",
      "function": "ServiceCatalog",
      "action": "ReadWrite",
      "specificationCharacteristic": [
        {
          "@type": "CharacteristicSpecification",
          "name": "organizationId",
          "valueType": "string",
          "characteristicValueSpecification": [
            { "@type": "StringCharacteristicValueSpecification", "valueType": "string", "value": "vodafone" }
          ]
        }
      ]
    }
  ]
}
```

### How the component decides

The component does this for every call, whoever makes it. The interface cannot skip it.

![How a component decides whether to answer 401, 403, 404 or with data](diagrams/access-decision.svg)

### See it as another organization

Sign out, and sign in as `partner-service-manager`. It is the same interface and the same API call, but another catalog.

![The Service Catalog as the partner](images/service-catalog-partner.png)

Now sign in as `vodafone-operations`. This user sees the Vodafone catalog but can only view it, so **Create service catalog** is missing.

| `vodafone-service-designer` | `vodafone-operations` |
|---|---|
| ![The list with a create button](images/list-designer.png) | ![The list without a create button](images/list-operations.png) |

The interface does not know the roles. It asks the API what this user may do, as the next section shows.

### The same in Postman

Hiding a button protects nothing. In Postman there is no interface, and the component gives the same answers.

[Import the collection](#set-up-postman) and send the folders in order. The screenshots are from Postman without an account, so they do not show the collection.

**A token.** In folder 1, send **Token for vodafone-service-designer** and choose **Visualize** in the response. It has the same kinds of claims as in the API log. `azp` differs, because another application asked for it. `aud` and `resource_access` have more components, because this token is for calling all of them.

![The token in Postman](images/postman-token.png)

**No token.** In folder 2, send **Without a token**. The component refuses the call.

![A call without a token](images/postman-no-token.png)

```http
GET /sc1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4/serviceCatalog

401 Unauthorized
WWW-Authenticate: Bearer

{ "code": 40, "reason": "Missing credentials", "message": "An access token is required" }
```

**A changed token.** The next request sends the designer's token with the roles changed to `catalog-administrator`. The signature does not match any more.

```http
401 Unauthorized
WWW-Authenticate: Bearer error="invalid_token"

{ "code": 41, "reason": "Invalid credentials", "message": "The access token is not valid for this component" }
```

**The entry point.** This is the root of the API. It lists the operations that the caller may use, which is how the interface knows which buttons to show.

| As `vodafone-service-designer` | As `vodafone-operations` |
|---|---|
| ![The entry point for the designer](images/postman-entry-designer.png) | ![The entry point for operations](images/postman-entry-operations.png) |

The designer gets every operation:

```json
{
  "_links": {
    "self": { "href": "/sc1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4/", "title": "Service Catalog Management", "version": "4.0.0" },
    "listServiceCatalog": { "href": "/sc1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4/serviceCatalog", "method": "GET" },
    "createServiceCatalog": { "href": "/sc1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4/serviceCatalog", "method": "POST" },
    "retrieveServiceCatalog": { "href": "/sc1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4/serviceCatalog/{id}", "method": "GET" },
    "patchServiceCatalog": { "href": "/sc1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4/serviceCatalog/{id}", "method": "PATCH" },
    "deleteServiceCatalog": { "href": "/sc1-servicecatalogmanagement/tmf-api/serviceCatalogManagement/v4/serviceCatalog/{id}", "method": "DELETE" }
  }
}
```

Operations gets only `listServiceCatalog` and `retrieveServiceCatalog`. Without a token there is only `self`. (The examples leave out the descriptions and the other resources.)

![The entry point tells the interface what the user may do, and the component checks again](diagrams/entry-point.svg)

**The same list for two organizations.** Send **Catalogs as vodafone-service-designer** and **Catalogs as partner-service-manager**. The requests differ only in the token.

| As `vodafone-service-designer` | As `partner-service-manager` |
|---|---|
| ![The catalogs for Vodafone](images/postman-list-designer.png) | ![The catalogs for the partner](images/postman-list-partner.png) |

```json
[
  {
    "name": "Vodafone Service Catalog",
    "lifecycleStatus": "Active",
    "relatedParty": [
      { "id": "vodafone", "name": "Vodafone", "role": "Owner", "@referredType": "Organization" }
    ]
  }
]
```

The component compares the `Owner` in `relatedParty` with the `organizationId` in the permission set.

**What is refused.** The last requests in the folder:

| Request | Answer |
|---|---|
| A Vodafone catalog as `partner-service-manager` | `404` `{"code":60,"reason":"Resource not found","message":"No resource with given id found"}` |
| Create a catalog as `vodafone-operations` | `403` `{"code":50,"reason":"Access denied","message":"Your roles do not allow this operation"}` |
| Catalogs as `vodafone-sales-agent`, who has no role here | `401` `{"code":41,"reason":"Invalid credentials","message":"The access token is not valid for this component"}` |

The first is `404` and not `403`, so that the partner does not learn that the catalog exists. The last is `401`, because Keycloak leaves a component out of `aud` when the user has no role in it.

## Part 2: The Product Catalog

This interface shows two components: the Product Catalog, and the Service Catalog behind it. A product specification in one refers to service specifications in the other.

### As a sales agent

Open https://ui.localhost/pcui-productcatalogui/ui/ and sign in as `vodafone-sales-agent`. The map shows the products. Under **Service specifications** it says that you don't have permission to see these, and the menu has no Service Catalog.

![The Product Catalog as the sales agent](images/product-catalog-sales.png)

Choose **Specifications** in the menu, and then **Pay As You Go Mobile**. The sales agent sees the names of the services, because the product specification has them, but cannot open them.

![A product specification as the sales agent](images/product-specification-sales.png)

The API log shows why. The interface asked for the entry point of the Service Catalog, and got `401`. That usually means that a token is not valid. Here the token is good, but does not name the Service Catalog, because this user has no role there. The interface treats that as having no permission, like a `403`. It does not show an error, and makes no more calls there.

![The API log as the sales agent](images/product-catalog-log-sales.png)

### As operations

Choose **Sign out**, and sign in as `vodafone-operations`. The menu now has the Service Catalog, and the map goes on to the service specifications.

![The Product Catalog as operations](images/product-catalog-operations.png)

In the same product specification, the services are now links.

![A product specification as operations](images/product-specification-operations.png)

They open the service specification, which comes from the other component.

![A service specification in the Product Catalog interface](images/service-specification-operations.png)

The API log has calls to both components, with the same token.

![The API log as operations](images/product-catalog-log-operations.png)

![The Product Catalog interface sends the token of the user to two components](diagrams/product-catalog.svg)

Each component decides for itself. The interface calls two components, but the token of the sales agent is only for one of them:

```json
"resource_access": {
  "pc1-productcatalogmanagement": { "roles": ["vodafone-sales-agent"] },
  "pcui-productcatalogui": { "roles": ["productCatalogUIUser"] }
}
```

Folder 3 of the Postman collection makes the same calls. This is the reference in the product specification. The sales agent gets `401` for the service specification that it names, and operations gets `200`.

```json
{
  "name": "Pay As You Go Mobile",
  "serviceSpecification": [
    {
      "id": "…",
      "href": "…/tmf-api/serviceCatalogManagement/v4/serviceSpecification/…",
      "name": "Vodafone Mobile Voice Specification",
      "@referredType": "ServiceSpecification"
    }
  ]
}
```

## Part 3: Product ordering

So far, components only answered calls that had the token of a user. Here one component calls others.

### Place an order

Open https://ui.localhost/poui-productordercaptureui/ui/ and sign in as `vodafone-sales-agent`. The map goes from the orders to the offerings and specifications behind them.

![The Product ordering interface](images/product-ordering-map.png)

1. Choose **Product orders**, and then **Create product order**.
2. Under **Customer**, choose who the order is for, such as **Priya Shah**. For a new customer, enter a name and a number.
3. Enter a description, and choose the offering **Unlimited Lite SIM Only 12-month**.
4. Choose **Create product order**.

![A new product order](images/order-form.png)

The form does not ask for an owner. The order gets one all the same: its **Owner** is Vodafone, because the sales agent works for Vodafone. Product Order Capture sets it from the role in the token, so a user cannot place an order for a partner.

The order is acknowledged. It has a **Product**, with a link: Product Order Capture created that in the Product Inventory. The API log has one `POST`, to `po1`. The interface did not create the product.

![The order and its API log](images/order-placed.png)

Choose **Products** in the menu to see the new product. It has the same customer and owner as the order.

![The products in the inventory](images/products.png)

The sales agent can only view the Product Inventory. In folder 4 of the Postman collection, **Create a product as vodafone-sales-agent** gets `403`. So who created the product?

### The component's own token

Product Order Capture did, as itself. It has its own account in Keycloak, and gets a token with that.

It does not use that token for everything. It looks up the offering in the Product Catalog with the token of the sales agent, so nobody can order an offering that they cannot see.

![Product Order Capture reads the Product Catalog with the token of the user, and calls the Product Inventory with its own](diagrams/component-token.svg)

Folder 5 of the Postman collection gets such a token by hand. Compare it with the token of a user:

```json
{
  "iss": "http://localhost:8083/auth/realms/odari",
  "aud": ["pc1-productcatalogmanagement", "pi1-productinventory", "account"],
  "azp": "po1-productordercaptureandvalidation",
  "preferred_username": "service-account-po1-productordercaptureandvalidation",
  "resource_access": {
    "pc1-productcatalogmanagement": { "roles": ["product-order-capture"] },
    "pi1-productinventory": { "roles": ["product-order-capture"] }
  }
}
```

| | Token of the user | Token of the component |
|---|---|---|
| Who it is for | `vodafone-sales-agent` | `service-account-po1-…` |
| How it is requested | The user signs in | Client ID and secret, without a user |
| `aud` | The components that the interface calls and where the user has a role | Only `pc1` and `pi1`. Any other component answers `401` |
| Role | `vodafone-sales-agent` | `product-order-capture` |
| Used for | Calls from an interface to a component, and looking up the offerings of an order | Other calls from one component to another |

### The roles between components

A role connects each pair of components. It does up to two things: it tells the Canvas to connect them, and its permission set says what the caller may do.

| Caller | Role | On | Permission set | Whose token does it send? |
|---|---|---|---|---|
| Product Order Capture (`po1`) | `product-order-capture` | `pc1` | View, all organizations. Used only when Product Order Capture does not check tokens | The user's |
| Product Order Capture (`po1`) | `product-order-capture` | `pi1` | **Change** products, all organizations | Its own |
| Service Catalog interface (`scui`) | `service-catalog-ui` | `sc1` | None | The user's |
| Product Catalog interface (`pcui`) | `product-catalog-ui` | `pc1`, `sc1` | None | The user's |
| Product ordering interface (`poui`) | `product-order-ui` | All five | None | The user's |
| Inventory interface (`iui`) | `inventory-ui` | `pi1`, `si1` | None | The user's |

The interfaces have no permissions of their own, so nobody can do more through an interface than with their own token. Product Order Capture covers all organizations, because it works for all of them. It must therefore check each order against the token of the user first, and it does: **Place an order for another organization** in folder 4 names another owner, and gets `403`. **Order an offering of another organization** in folder 5 names an offering that the sales agent cannot see, and gets `422`, as for one that does not exist.

![What the Canvas and connect.mjs do to let Product Order Capture call the others](diagrams/component-roles.svg)

### The two Keycloak clients of an interface

Keycloak has one client for each component, and a second one for each interface. For Product ordering, these are:

| | `poui-productordercaptureui` | `poui-productordercaptureui-ui` |
|---|---|---|
| Who creates it | The Identity Config operator, TMFOP003, as for every component | The ExposedUI operator, [TMFOP013](https://github.com/LesterThomas/TMFOP013-User-Interface-Exposure), as for every `ExposedUI` |
| What it is for | The identity of the interface as a component. It holds the role that opens the interface, and its service account has the roles in the table above | Signing in |
| Whose token it gets | The component's own. The interface never asks for one, but [Product Order Capture does](#the-components-own-token) with its client | The user's |
| Where it can send people after signing in | Nowhere | Only to this interface |

One client could do both jobs. They are separate for these reasons:

- **Each operator looks after its own client.** The ExposedUI operator can correct or delete the client for signing in without touching the identity of the component.
- **A leaked secret does less.** The interface only has the secret of the second client, which has no service account. Nobody can use it to call other components as this one.
- **Tokens have separate limits.** **Full scope allowed**, below, is a setting of the whole client. On a shared client, it would limit the tokens of users and those of the component together.

[The README of the ExposedUI operator](https://github.com/LesterThomas/TMFOP013-User-Interface-Exposure#why-signing-in-has-its-own-keycloak-client) has more about this choice.

### Which components a token is for

A token for one component is no use for another, so a stolen or misused one does less harm. Two things decide which components are in `aud`:

- **Where the user has a role.** A user has no role in a component that they may not use.
- **Which roles the application may ask for.** For the client of each interface, such as `poui-productordercaptureui-ui`, `setup.mjs` turns off **Full scope allowed** in Keycloak and lists the roles of the components in [the table of roles](#the-roles-between-components).

That is a list of roles, so a role that you add later is not in the tokens yet. Run `setup.mjs` again after adding one.

### See who called

The components write each decision to their log. After placing an order:

```bash
kubectl logs -n components deploy/po1-productorderingapi --tail=200 | grep '"method":"POST"'
kubectl logs -n components deploy/pi1-productinventoryapi --tail=200 | grep '"method":"POST"'
```

The first shows the user, and the second the component:

```text
authorization: {"mode":"enforce","method":"POST","path":"…/productOrder","client":"poui-productordercaptureui-ui","subject":"…","roles":["vodafone-sales-agent"],"outcome":"allowed for organizations vodafone"}
authorization: {"mode":"enforce","method":"POST","path":"…/product","client":"po1-productordercaptureandvalidation","subject":"…","roles":["product-order-capture"],"outcome":"allowed"}
```

### The order in Postman

Folder 4 places the same order. This is the request, as `vodafone-sales-agent`:

```http
POST /po1-productordercaptureandvalidation/tmf-api/productOrderingManagement/v4/productOrder
Authorization: Bearer eyJhbGciOiJSUzI1NiIs…
Content-Type: application/json
```

```json
{
  "description": "End-to-end demo order",
  "relatedParty": [
    { "id": "CUST-1001", "name": "Priya Shah", "role": "Customer", "@referredType": "Individual" }
  ],
  "productOrderItem": [
    {
      "id": "1",
      "action": "add",
      "quantity": 1,
      "productOffering": { "id": "…", "name": "Unlimited Lite SIM Only 12-month" },
      "product": {
        "productCharacteristic": [
          { "name": "simType", "valueType": "string", "value": "Physical SIM" },
          { "name": "internationalRoaming", "valueType": "boolean", "value": true }
        ]
      }
    }
  ]
}
```

The response is the order. The component added the owner, and the product now has the address of a record in the other component:

```json
{
  "id": "…",
  "state": "acknowledged",
  "relatedParty": [
    { "id": "CUST-1001", "name": "Priya Shah", "role": "Customer", "@referredType": "Individual" },
    { "id": "vodafone", "role": "Owner", "@referredType": "Organization" }
  ],
  "productOrderItem": [
    {
      "id": "1",
      "action": "add",
      "product": {
        "id": "…",
        "href": "…/pi1-productinventory/tmf-api/productInventory/v4/product/…",
        "name": "Unlimited Lite SIM Only 12-month"
      }
    }
  ]
}
```

The owner has no name, because the permission set only holds the ID of the organization. The interface finds the name in the catalogs. In the Product Inventory, the product has the same parties, and refers back to the order:

```json
{
  "name": "Unlimited Lite SIM Only 12-month",
  "status": "created",
  "relatedParty": [
    { "id": "CUST-1001", "name": "Priya Shah", "role": "Customer", "@referredType": "Individual" },
    { "id": "vodafone", "role": "Owner", "@referredType": "Organization" }
  ],
  "productOrderItem": [
    { "productOrderId": "…", "orderItemId": "1", "orderItemAction": "add" }
  ]
}
```

Folder 5 ends with what the component's own token is good for:

| Request, with the token of Product Order Capture unless it says otherwise | Answer |
|---|---|
| List the offerings in the Product Catalog | `200`, with those of every organization. The sales agent only gets those of Vodafone |
| Order an offering of Example MVNO Ltd, with the token of the sales agent | `422`. The component can see that offering, and the sales agent cannot |
| Create a product catalog | `403`. The role may only view there |
| List the service catalogs | `401`. The token is not meant for that component |

## Set up the demo

### What you need

- An ODA Canvas, with `kubectl` connected to it, and with:
  - the dependency operator that uses [Keycloak authorization](https://github.com/tmforum-oda/oda-canvas/tree/main/source/operators/TMFOP005-Dependency-Management/dependency-management-using-keycloak-authorization)
  - the Identity Config operator from version 2.1.0, which tells components and interfaces about the identity provider ([pull request 768](https://github.com/tmforum-oda/oda-canvas/pull/768))
  - the credentials operator, which gives components their Keycloak secret
  - the ExposedUI operator, [TMFOP013](https://github.com/LesterThomas/TMFOP013-User-Interface-Exposure), which publishes the interfaces at `https://ui.localhost`
- Keycloak at an address that both you and your browser can reach, such as `http://localhost:8083/auth`
- [Helm](https://helm.sh), Node.js 22 or later with `npx`, and a copy of this repository

### Run the scripts

Run them in this folder, in this order. Each can run again without harm. The components that are already there are upgraded, not installed a second time.

```bash
export KEYCLOAK_ADMIN_PASSWORD="$(kubectl get secret canvas-keycloak -n canvas -o jsonpath='{.data.admin-password}' | base64 -d)"
export NODE_TLS_REJECT_UNAUTHORIZED=0   # only for a self-signed certificate, such as on localhost
export PASSWORD_FILE=~/demo-users.txt   # where the passwords of the users go

node deploy.mjs
node connect.mjs
node setup.mjs
node load-data.mjs
node check.mjs
```

In PowerShell:

```powershell
$env:KEYCLOAK_ADMIN_PASSWORD = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((kubectl get secret canvas-keycloak -n canvas -o jsonpath='{.data.admin-password}')))
$env:NODE_TLS_REJECT_UNAUTHORIZED = '0'
$env:PASSWORD_FILE = "$HOME\demo-users.txt"

node deploy.mjs
node connect.mjs
node setup.mjs
node load-data.mjs
node check.mjs
```

| Script | What it does |
|---|---|
| `deploy.mjs` | Installs the five components and four interfaces from the charts in this repository, with token checks on |
| `connect.mjs` | Gives the components and interfaces their [roles on each other](#the-roles-between-components), and waits until the Canvas has connected them |
| `setup.mjs` | Creates the [users](USERS.md) in Keycloak, with their roles and permission sets. It adds each new password to `PASSWORD_FILE`. It also limits [which components a token is for](#which-components-a-token-is-for) |
| `load-data.mjs` | Loads the sample data. It leaves out what already has data. `--reload` **deletes everything** in the catalogs, orders and inventories first, and loads it again |
| `check.mjs` | Checks what each user can see and change in every component, and removes the records that it made |

### Settings

The defaults are for a Canvas on `localhost`.

| Setting | Default | Meaning |
|---|---|---|
| `KEYCLOAK_ADMIN_PASSWORD` | required | Password of the Keycloak administrator |
| `KEYCLOAK_ADMIN` | `admin` | The Keycloak administrator |
| `PASSWORD_FILE` | required by `setup.mjs` | File that new passwords are added to. Keep it outside the repository |
| `KEYCLOAK_URL` | `http://localhost:8083/auth` | Address of Keycloak for browsers, which is also in the tokens as `iss` |
| `KEYCLOAK_INTERNAL_URL` | `http://canvas-keycloak.canvas.svc.cluster.local:8083/auth` | Address of Keycloak inside the cluster, for the charts that do not get it from the Canvas yet |
| `KEYCLOAK_REALM` | `odari` | Realm of the Canvas |
| `NAMESPACE` | `components` | Where the components are |
| `BASE_URL` | `https://localhost` | Address of the Canvas's gateway |
| `COMPONENT_NAMES` | `sc1-servicecatalogmanagement`, `pc1-productcatalogmanagement`, `po1-productordercaptureandvalidation`, `pi1-productinventory`, `si1-serviceinventory` | The components, as `<release name>-<component name>`, separated by commas |
| `UI_COMPONENT_NAMES` | `scui-servicecatalogui`, `pcui-productcatalogui`, `poui-productordercaptureui`, `iui-inventoryui` | The interfaces, in the same form. Set it to an empty value to leave them out |
| `ADMINISTRATOR_ROLE` | `permissionsAdministrator` | `security.authorization.administratorRole` of the charts |

Keep release names to four characters. Longer ones can make names that Kubernetes refuses.

### Set up Postman

1. Import both files from [`postman`](postman): the collection and the environment.
2. Select the environment **End-to-end demo - local Canvas**. Fill in the passwords of the four users, from your `PASSWORD_FILE`, and of the Keycloak administrator. Postman syncs environments to your account, so use only the passwords of a test Canvas.
3. In the settings of Postman, turn off **SSL certificate verification** if the Canvas has a self-signed certificate.
4. Send folder **0. Prepare** once. It adds a Keycloak client that lets Postman get a token with a password.
5. Send folder **1. Get tokens** before each part. The tokens last 5 minutes.

When you finish, send folder **6. Clean up**. It removes the order, the product and that client.

## After the demo

- Delete the order that you placed in the interface. Sign in as `vodafone-operations` in the Inventory interface to delete its product.
- If you changed permission sets, run `node setup.mjs` to put those of the demo users back.

## If something goes wrong

| What you see | What to do |
|---|---|
| A user cannot open an interface after it was reinstalled | Run `connect.mjs` and `setup.mjs`. The Canvas creates the Keycloak client again, without the roles |
| `load-data.mjs` has no permission after a component was reinstalled | Run `connect.mjs` and `setup.mjs`. The Canvas creates the Keycloak client again, without the roles |
| A component stays at `In-Progress-DepApi` in `kubectl get components -n components` | Run `connect.mjs`. It waits for an API that no role connects it to |
| `401` in Postman after some minutes | The token has expired. Send folder 1 again |
| An interface says that you may not use it, although you have its role | It does not know which claim has the roles. Check that the ConfigMap `<component name>-identity` has `roles_claim`, and look at the log of the interface |
| `503` from a component | It cannot reach Keycloak for the keys, or cannot read its permission sets. Look at its log |
| A user with a new role still has no permission in an interface | Run `setup.mjs`, which adds the role to the tokens of the interfaces, and sign out and in again |
| A changed role or permission set has no effect | A permission set takes up to a minute. A role in Keycloak is in the next token, so sign out and in again |
| The scripts report `fetch failed` | Check `KEYCLOAK_URL` and `BASE_URL`, and set `NODE_TLS_REJECT_UNAUTHORIZED=0` for a self-signed certificate |

## Changing the diagrams

The diagrams are images, made from the Mermaid files that are with them in [`diagrams`](diagrams). After changing one, make its image again in that folder:

```bash
npx -y @mermaid-js/mermaid-cli@11 -c config.json -b white -i overview.mmd -o overview.svg
```
