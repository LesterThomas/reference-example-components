{{/*
Checks security.authorization, and gives the mode: off, log or enforce.
*/}}
{{- define "productordercaptureandvalidation.authorizationMode" -}}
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
{{- end -}}
{{- $mode -}}
{{- end -}}

{{/*
The environment variables that tell an API how to check tokens. Empty when the mode is off.
*/}}
{{- define "productordercaptureandvalidation.authorizationEnv" -}}
{{- $mode := include "productordercaptureandvalidation.authorizationMode" . -}}
{{- if ne $mode "off" -}}
{{- $component := printf "%s-%s" .Release.Name .Values.component.name -}}
- name: AUTHORIZATION_MODE
  value: {{ $mode | quote }}
{{- $issuers := splitList "," (nospace .Values.security.authorization.issuer) }}
{{- /* Only for installations that set jwksUrl to Keycloak's address inside the cluster, without discoveryUrl: components sign in there, and Keycloak then names that address as the issuer. Istio can leave out its port */}}
{{- $internal := trimSuffix "/protocol/openid-connect/certs" .Values.security.authorization.jwksUrl }}
{{- if and (ne $internal .Values.security.authorization.jwksUrl) (not .Values.security.authorization.discoveryUrl) }}
{{- $issuers = concat $issuers (list $internal (regexReplaceAll "^(https?://[^/:]+):[0-9]+" $internal "${1}")) | uniq }}
{{- end }}
- name: AUTHORIZATION_ISSUER
  value: {{ join "," $issuers | quote }}
{{- with .Values.security.authorization.jwksUrl }}
- name: AUTHORIZATION_JWKS_URL
  value: {{ . | quote }}
{{- end }}
- name: AUTHORIZATION_ROLES_CLAIM
  value: {{ required "security.authorization.rolesClaim is required" .Values.security.authorization.rolesClaim | quote }}
- name: AUTHORIZATION_CLIENT_ID
  value: {{ .Values.security.authorization.clientId | default $component | quote }}
- name: AUTHORIZATION_AUDIENCE
  value: {{ .Values.security.authorization.audience | default .Values.security.authorization.clientId | default $component | quote }}
{{- end -}}
{{- end -}}

{{/*
Where the APIs read the identity provider's OpenID Connect discovery document. Empty when no issuer is set.
*/}}
{{- define "productordercaptureandvalidation.identityProviderEnv" -}}
{{- $auth := .Values.security.authorization -}}
{{- $issuer := first (splitList "," (nospace $auth.issuer)) -}}
{{- with $auth.discoveryUrl | default (ternary (printf "%s/.well-known/openid-configuration" (trimSuffix "/" $issuer)) "" (ne $issuer "")) -}}
- name: OIDC_DISCOVERY_URL
  value: {{ . | quote }}
{{- end -}}
{{- end -}}

{{/*
Where the APIs of the component read what each role may do. Empty when the mode is off.
*/}}
{{- define "productordercaptureandvalidation.permissionsEnv" -}}
{{- if ne (include "productordercaptureandvalidation.authorizationMode" .) "off" -}}
- name: AUTHORIZATION_PERMISSIONS_URL
  value: http://{{ .Release.Name }}-permissionspecapi:8080/{{ .Release.Name }}-{{ .Values.component.name }}/rolesAndPermissionsManagement/v5/permissionSpecificationSet
{{- end -}}
{{- end -}}

{{/*
NodePorts let callers go around the gateway, and reach MongoDB directly, so they are closed when access is enforced.
*/}}
{{- define "productordercaptureandvalidation.serviceType" -}}
{{- if eq (include "productordercaptureandvalidation.authorizationMode" .) "enforce" }}ClusterIP{{ else }}NodePort{{ end -}}
{{- end -}}
