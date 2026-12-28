# __TITLE__ UI

__DESCRIPTION__ The source code, and the interface's known limits, are described in [../../source/__NAME__](../../source/__NAME__/).

It is a **solution component**: an ODA Component that TM Forum has no specification for. It has the id `__ID__` in place of a TMFC number, and follows the same model as the standard components. The Canvas gives it the addresses of its dependent APIs, publishes it on the gateway, collects its [metrics](#metrics-and-traces) and creates the [role](#who-can-use-it) that people need to open it.

__ACCESS__

## Installation

Install the components first. On a Canvas with the [ExposedUI](https://github.com/LesterThomas/TMFOP013-User-Interface-Management) resource:

```
helm install ui oda-components/__COMPONENT__ -n components
```

The Canvas then publishes the interface and sets up its sign-in. On other Canvases, the chart publishes it with an Istio VirtualService, and you set up sign-in yourself. This is for a Canvas on `localhost`:

```
helm install ui oda-components/__COMPONENT__ -n components \
  --set signIn.issuer=http://localhost:8083/auth/realms/odari \
  --set signIn.internalUrl=http://canvas-keycloak.canvas.svc.cluster.local:8083/auth/realms/odari \
  --set-string 'podAnnotations.traffic\.sidecar\.istio\.io/excludeOutboundPorts=8083'
```

It needs a Keycloak client named `__COMPONENT__`, with the redirect address `https://localhost/ui-__COMPONENT__/ui/auth/callback` and the post logout redirect address `https://localhost/ui-__COMPONENT__/ui/`.

Without `signIn.issuer` there is no sign-in, so anyone who can reach the gateway can change the data. Set `gateway.enabled=false` in that case.

Then connect the [dependent APIs](#dependent-apis), and open https://localhost/ui-__COMPONENT__/ui/.

## Dependent APIs

| Name | API | Component |
|---|---|---|
__DEPENDENT_TABLE__

The component stays at `In-Progress-DepApi` until the Canvas has resolved all of them. How that happens depends on the dependency operator of the Canvas:

| Operator | What to do |
|---|---|
| [Keycloak authorization](https://github.com/tmforum-oda/oda-canvas/tree/main/source/operators/TMFOP005-Dependency-Management/dependency-management-using-keycloak-authorization) | In Keycloak, open the client named after this component, such as `ui-__COMPONENT__`. Under **Service account roles**, assign a role of **each** component in the table. Remove a role to disconnect that component |
| [Simple](https://github.com/tmforum-oda/oda-canvas/tree/main/source/operators/TMFOP005-Dependency-Management/simple-dependency-management) | Nothing. It takes the first API that matches, which can belong to another installation if there are several |

Any role connects the interface. It calls the APIs with the token of the person who is signed in, never with its own service account, so choose a role that grants nothing.

The Canvas finds an API by the address of its specification. A component that declares another address for the same API is not found: change the address in this chart's Component to match, and in `ui.config.json`.

## Who can use it

People need the role `__ROLE__` on the interface's own Keycloak client, such as `ui-__COMPONENT__`. The Canvas creates the role, and you assign it to people or groups. It only opens the interface. Set `security.userRole` to an empty value to let in everyone who can sign in.

Someone without permission in one of the components can still open the interface. It leaves out what they may not see and says so, and does not show an error. This covers a `403`, and also the `401` that a component answers when someone has no role in it, because Keycloak then leaves it out of their token. An expired token still leads to signing in again.

By default, Keycloak puts all of a person's roles in their token, also those for other components. To limit that, turn off **Full scope allowed** in the client that people sign in with, such as `ui-__COMPONENT__-ui`, and add the roles of the components in the table above and `__ROLE__` to its scope. [The end-to-end demo](../../source/EndToEndDemo/README.md#which-components-a-token-is-for) has a script for it.

The Canvas deletes that client when you uninstall the interface. After installing it again, assign this role and the ones for the dependent APIs once more. An upgrade keeps them.

## Metrics and traces

The component declares its metrics as a management API at `/<component name>/metrics`, on port 4000.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `__COMPONENT___sign_ins_total` | Counter | `result`: `succeeded`, `without_role`, `failed` | Sign-ins |
| `__COMPONENT___refused_calls_total` | Counter | `by`: `interface`, `component`; `api` | Calls that a role or token did not allow |
| `__COMPONENT___api_call_duration_seconds` | Histogram | `api`, `method`, `status` | How long the components' APIs took. Status 0 means no answer |
| `__COMPONENT___connected` | Gauge | `component` | 1 if the dependent APIs of that component are resolved |
| `__COMPONENT___sessions` | Gauge | | People who are signed in |

Each request from a browser starts a trace, which continues into Keycloak and the components with B3 headers. Traces go to `tracing.url`, and hold no tokens, ids or names. Set `tracing.enabled=false` on a Canvas without a collector.

## Without an ODA Canvas

```
helm install ui oda-components/__COMPONENT__ -n components \
  --set component.enabled=false --set gateway.enabled=false --set signIn.publicUrl=http://localhost:8080
kubectl port-forward -n components svc/ui-__COMPONENT__ 8080:8080
```

Then open http://localhost:8080. The interface builds the addresses of the APIs from the release names in `components`, or takes them from the `url` values.

## Configuration

| Variable Name | Default | Explanation |
|---|---|---|
| `image` | `__IMAGE__` | Docker image |
| `component.enabled` | `true` | Installs it as an ODA Component. The `components` values are only used without it |
| `component.id`, `component.name` | `__ID__`, `__COMPONENT__` | Identity of the solution component |
| `security.canvasSystemRole` | `canvasRole` | Keycloak role that the Canvas creates for its own use |
| `security.userRole` | `__ROLE__` | Role that people need to use the interface. Empty lets in everyone who can sign in |
| `metrics.port` | `4000` | Port of the metrics |
| `tracing.enabled`, `tracing.url` | `true`, the collector of the Canvas observability stack | Where traces are sent, with OTLP over HTTP |
| `canvas.infoUrl` | `http://info.canvas.svc.cluster.local` | Canvas information service, which has the addresses of the dependent APIs |
| `canvas.localGatewayUrl` | `https://istio-ingress.istio-ingress.svc.cluster.local` | Used in place of `https://localhost` in those addresses, without checking the certificate |
| `gateway.enabled` | `true` | Publishes the interface on the gateway |
| `gateway.name`, `gateway.host` | `canvas/component-gateway`, `*` | Istio Gateway and host name of the VirtualService |
| `exposedUI.enabled` | `true` | Uses the `ExposedUI` resource, if the Canvas has it, in place of that VirtualService and the `signIn` settings |
| `exposedUI.title` | `__TITLE__` | The name that people see, for example in a portal |
__VALUES_TABLE__
| `signIn.issuer` | empty | Keycloak realm as browsers reach it. Empty means no sign-in |
| `signIn.internalUrl` | the issuer | Keycloak realm as the pod reaches it |
| `signIn.publicUrl` | `https://localhost` | Where browsers reach the interface, without `basePath` |
| `signIn.clientId` | `__COMPONENT__` | Keycloak client that people sign in with |
| `signIn.clientSecretName` | empty | Secret with the key `client-secret`, if that client is confidential |
| `podAnnotations` | empty | Annotations on the pod |
| `basePath` | `/<component name>/ui`, or the root without a Canvas | Path to serve the interface under |
| `service.type`, `service.port` | `ClusterIP`, `8080` | Kubernetes Service |
| `resources` | see `values.yaml` | Container resource requests and limits |
