{{/* The component's name. Every ODA Component is named <release>-<component>. */}}
{{- define "servicecatalogui.componentName" -}}
{{ .Release.Name }}-{{ .Values.component.name }}
{{- end }}

{{/* The path that the interface is served under, without a trailing slash. Empty means the root. */}}
{{- define "servicecatalogui.basePath" -}}
{{- $path := .Values.basePath | default (ternary (printf "%s/ui" (include "servicecatalogui.componentName" .)) "" .Values.component.enabled) | trimAll "/" -}}
{{- with $path }}/{{ . }}{{ end -}}
{{- end }}

{{- define "servicecatalogui.metricsPath" -}}
{{ if .Values.component.enabled }}/{{ include "servicecatalogui.componentName" . }}{{ end }}/metrics
{{- end }}
