# Service Catalog UI

A web interface for viewing and editing everything in a [Service Catalog Management](../ServiceCatalogManagement/) component (TMFC006), and for creating its permission sets. The source code, and the interface's known limits, are described in [../../source/ServiceCatalogUI](../../source/ServiceCatalogUI/).

This is an ordinary Helm chart with one Deployment and one Service. It is not an ODA Component, so the Canvas does not manage it.

## Installation

Install it in the same namespace as the component, and give the component's release name:

```
helm install catalog-ui oda-components/servicecatalogui --set catalog.releaseName=r1 -n components
kubectl port-forward -n components svc/catalog-ui-svcatui 8080:8080
```

Then open http://localhost:8080.

This has no sign-in, so anyone who can reach the interface can change the catalog and its roles.

## Sign-in

People can sign in with Keycloak and see only what their role allows. This needs the component to check access too, with [`security.authorization.mode=enforce`](../ServiceCatalogManagement/README.md#role-based-access). In Keycloak it needs a client for the interface, with the redirect address `<publicUrl><basePath>/auth/callback` and the post logout redirect address `<publicUrl><basePath>/`. The [sample accounts script](../../source/ServiceCatalogManagement/tests/VodafoneAndPartner/README.md#accounts-for-the-user-interface) creates that client and three users.

On an ODA Canvas on `localhost`:

```
helm upgrade --install catalog-ui oda-components/servicecatalogui -n components \
  --set catalog.releaseName=r1 \
  --set signIn.issuer=http://localhost:8083/auth/realms/odari \
  --set signIn.internalUrl=http://canvas-keycloak.canvas.svc.cluster.local:8083/auth/realms/odari \
  --set-string 'podAnnotations.traffic\.sidecar\.istio\.io/excludeOutboundPorts=8083'
```

- `signIn.issuer` must be the address that browsers use, and an issuer that the component accepts.
- `podAnnotations` is for namespaces with Istio sidecars, which otherwise change the host name that Keycloak puts in the tokens.
- Use an `https` `signIn.publicUrl` for anything other than `localhost`. The session cookie is then only sent over HTTPS.
- Sessions are kept in memory, so a restart signs everyone out, and the interface runs as one replica.

The interface can then also show an [API log](../../source/ServiceCatalogUI/README.md#api-log) of its calls to Keycloak and the component.

## Configuration

| Variable Name | Default | Explanation |
|---|---|---|
| `image` | `lesterthomas/servicecatalogui:1.2.0` | Docker image |
| `catalog.releaseName` | `r1` | Helm release name of the component |
| `catalog.componentName` | `<releaseName>-servicecatalogmanagement` | Name of the component |
| `catalog.urls.serviceCatalog` | built from the names | Base URL of the TMF633 API |
| `catalog.urls.serviceQuality` | built from the names | Base URL of the TMF657 API |
| `catalog.urls.permissions` | built from the names | Base URL of the TMF672 API |
| `catalog.urls.permissionsInternal` | built from the names | The permission sets on the component's internal port, used with sign-in |
| `signIn.issuer` | empty | Keycloak realm as browsers reach it. Empty means no sign-in |
| `signIn.internalUrl` | the issuer | Keycloak realm as the pod reaches it |
| `signIn.publicUrl` | `http://localhost:8080` | Where browsers reach the interface, without `basePath` |
| `signIn.clientId` | `service-catalog-ui` | Keycloak client that people sign in with |
| `signIn.clientSecretName` | empty | Secret with the key `client-secret`, if that client is confidential |
| `signIn.componentClientId` | the component's name | Keycloak client that holds the component's roles |
| `signIn.administratorRole` | `permissionsAdministrator` | The component's `security.authorization.administratorRole` |
| `podAnnotations` | empty | Annotations on the pod |
| `basePath` | empty | Path to serve the interface under, such as `/service-catalog-ui` |
| `service.type` | `ClusterIP` | Kubernetes Service type |
| `service.port` | `8080` | Service port |
| `resources` | see `values.yaml` | Container resource requests and limits |
