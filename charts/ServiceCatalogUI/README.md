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

The interface has no sign-in, so its Service is `ClusterIP` by default. Anyone who can reach it can change the catalog and its roles. Put an authenticating proxy in front of it before you expose it.

## Configuration

| Variable Name | Default | Explanation |
|---|---|---|
| `image` | `tmforumodacanvas/servicecatalogui:1.0.0` | Docker image |
| `catalog.releaseName` | `r1` | Helm release name of the component |
| `catalog.componentName` | `<releaseName>-servicecatalogmanagement` | Name of the component |
| `catalog.urls.serviceCatalog` | built from the names | Base URL of the TMF633 API |
| `catalog.urls.serviceQuality` | built from the names | Base URL of the TMF657 API |
| `catalog.urls.permissions` | built from the names | Base URL of the TMF672 API |
| `basePath` | empty | Path to serve the interface under, such as `/service-catalog-ui` |
| `service.type` | `ClusterIP` | Kubernetes Service type |
| `service.port` | `8080` | Service port |
| `resources` | see `values.yaml` | Container resource requests and limits |
