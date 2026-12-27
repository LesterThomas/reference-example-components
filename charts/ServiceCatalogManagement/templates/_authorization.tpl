{{/*
Checks security.authorization, and gives the mode: off, log or enforce.
*/}}
{{- define "servicecatalogmanagement.authorizationMode" -}}
{{- $auth := .Values.security.authorization -}}
{{- /* An unquoted off is a boolean in YAML */ -}}
{{- $mode := ternary "off" (toString $auth.mode) (eq (toString $auth.mode) "false") -}}
{{- if not (has $mode (list "off" "log" "enforce")) -}}
{{- fail "security.authorization.mode must be off, log or enforce" -}}
{{- end -}}
{{- if ne $mode "off" -}}
{{- if not .Values.permissionspec.enabled -}}
{{- fail "security.authorization needs the TMF672 API, so set permissionspec.enabled=true" -}}
{{- end -}}
{{- $_ := required "security.authorization.issuer is required" $auth.issuer -}}
{{- $_ := required "security.authorization.jwksUrl is required" $auth.jwksUrl -}}
{{- end -}}
{{- $mode -}}
{{- end -}}

{{/*
The environment variables that tell an API how to check tokens. Empty when the mode is off.
*/}}
{{- define "servicecatalogmanagement.authorizationEnv" -}}
{{- $mode := include "servicecatalogmanagement.authorizationMode" . -}}
{{- if ne $mode "off" -}}
{{- $component := printf "%s-%s" .Release.Name .Values.component.name -}}
- name: AUTHORIZATION_MODE
  value: {{ $mode | quote }}
- name: AUTHORIZATION_ISSUER
  value: {{ .Values.security.authorization.issuer | quote }}
- name: AUTHORIZATION_JWKS_URL
  value: {{ .Values.security.authorization.jwksUrl | quote }}
- name: AUTHORIZATION_CLIENT_ID
  value: {{ .Values.security.authorization.clientId | default $component | quote }}
- name: AUTHORIZATION_AUDIENCE
  value: {{ .Values.security.authorization.audience | default .Values.security.authorization.clientId | default $component | quote }}
{{- end -}}
{{- end -}}

{{/*
Where the TMF633 and TMF657 APIs read what each role may do. Empty when the mode is off.
*/}}
{{- define "servicecatalogmanagement.permissionsEnv" -}}
{{- if ne (include "servicecatalogmanagement.authorizationMode" .) "off" -}}
- name: AUTHORIZATION_PERMISSIONS_URL
  value: http://{{ .Release.Name }}-permissionspecapi:8080/{{ .Release.Name }}-{{ .Values.component.name }}/rolesAndPermissionsManagement/v5/permissionSpecificationSet
# The APIs sign in as the component, to look up what the listeners of their events may see
- name: AUTHORIZATION_TOKEN_URL
  value: {{ include "servicecatalogmanagement.tokenUrl" . | quote }}
- name: AUTHORIZATION_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.security.authorization.clientSecretName | default (printf "%s-%s-keycloak-client" .Release.Name .Values.component.name) }}
      key: client-secret
      optional: true
{{- end -}}
{{- end -}}

{{/*
Keycloak's token endpoint, next to its public keys unless it is set.
*/}}
{{- define "servicecatalogmanagement.tokenUrl" -}}
{{- $auth := .Values.security.authorization -}}
{{- $url := $auth.tokenUrl | default (regexReplaceAll "/certs/?$" $auth.jwksUrl "/token") -}}
{{- if and (not $auth.tokenUrl) (eq $url $auth.jwksUrl) -}}
{{- fail "security.authorization.tokenUrl is required, because jwksUrl does not end in /certs" -}}
{{- end -}}
{{- $url -}}
{{- end -}}

{{/*
NodePorts let callers go around the gateway, and reach MongoDB directly, so they are closed when access is enforced.
*/}}
{{- define "servicecatalogmanagement.serviceType" -}}
{{- if eq (include "servicecatalogmanagement.authorizationMode" .) "enforce" }}ClusterIP{{ else }}NodePort{{ end -}}
{{- end -}}
