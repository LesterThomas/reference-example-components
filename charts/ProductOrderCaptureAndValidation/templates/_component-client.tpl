{{/*
How the component signs in to the identity provider as itself, to call other components' APIs. The
token endpoint comes from the provider's discovery document, unless security.componentClient.tokenUrl
is set. The Canvas's credentials operator creates the Secret after the pods have started, so it is
optional and mounted as files: the APIs read it when they need it.
*/}}
{{- define "productordercaptureandvalidation.componentClientTokenUrl" -}}
{{- $auth := .Values.security.authorization -}}
{{- /* Only for installations that set jwksUrl to Keycloak's address inside the cluster, without discoveryUrl */ -}}
{{- $sibling := ternary (regexReplaceAll "/certs/?$" $auth.jwksUrl "/token") "" (and (regexMatch "/protocol/openid-connect/certs/?$" $auth.jwksUrl) (not $auth.discoveryUrl)) -}}
{{- .Values.security.componentClient.tokenUrl | default $sibling -}}
{{- end -}}

{{/* Not empty if the component can sign in */}}
{{- define "productordercaptureandvalidation.componentClientEnabled" -}}
{{- include "productordercaptureandvalidation.componentClientTokenUrl" . | default (include "productordercaptureandvalidation.identityProviderEnv" .) -}}
{{- end -}}

{{- define "productordercaptureandvalidation.componentClientEnv" -}}
{{- if include "productordercaptureandvalidation.componentClientEnabled" . }}
{{- with include "productordercaptureandvalidation.componentClientTokenUrl" . }}
- name: COMPONENT_CLIENT_TOKEN_URL
  value: {{ . | quote }}
{{- end }}
{{- with .Values.security.componentClient.scope }}
- name: COMPONENT_CLIENT_SCOPE
  value: {{ . | quote }}
{{- end }}
{{- with .Values.security.componentClient.scopes }}
- name: COMPONENT_CLIENT_SCOPES
  value: {{ toJson . | quote }}
{{- end }}
- name: COMPONENT_CLIENT_DIR
  value: /var/run/secrets/component-client
{{- end }}
{{- end -}}

{{- define "productordercaptureandvalidation.componentClientMount" -}}
{{- if include "productordercaptureandvalidation.componentClientEnabled" . }}
volumeMounts:
- name: component-client
  mountPath: /var/run/secrets/component-client
  readOnly: true
{{- end }}
{{- end -}}

{{- define "productordercaptureandvalidation.componentClientVolume" -}}
{{- if include "productordercaptureandvalidation.componentClientEnabled" . }}
volumes:
- name: component-client
  secret:
    secretName: {{ .Values.security.componentClient.secretName | default (printf "%s-%s-secret" .Release.Name .Values.component.name) }}
    optional: true
{{- end }}
{{- end -}}
