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
NodePorts let callers go around the gateway, and reach MongoDB directly, so they are closed when access is enforced.
*/}}
{{- define "servicecatalogmanagement.serviceType" -}}
{{- if eq (include "servicecatalogmanagement.authorizationMode" .) "enforce" }}ClusterIP{{ else }}NodePort{{ end -}}
{{- end -}}
