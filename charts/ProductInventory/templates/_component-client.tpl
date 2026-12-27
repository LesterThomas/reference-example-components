{{/*
How the component signs in to Keycloak as itself, to call other components' APIs. The Canvas's
credentials operator creates the Secret after the pods have started, so it is optional and mounted
as files: the APIs read it when they need it.
*/}}
{{- define "productinventory.componentClientTokenUrl" -}}
{{- $jwksUrl := toString ((.Values.security.authorization | default dict).jwksUrl | default "") -}}
{{- $sibling := ternary (regexReplaceAll "/certs/?$" $jwksUrl "/token") "" (regexMatch "/certs/?$" $jwksUrl) -}}
{{- .Values.security.componentClient.tokenUrl | default $sibling -}}
{{- end -}}

{{- define "productinventory.componentClientEnv" -}}
{{- with include "productinventory.componentClientTokenUrl" . }}
- name: COMPONENT_CLIENT_TOKEN_URL
  value: {{ . | quote }}
- name: COMPONENT_CLIENT_DIR
  value: /var/run/secrets/component-client
{{- end }}
{{- end -}}

{{- define "productinventory.componentClientMount" -}}
{{- if include "productinventory.componentClientTokenUrl" . }}
volumeMounts:
- name: component-client
  mountPath: /var/run/secrets/component-client
  readOnly: true
{{- end }}
{{- end -}}

{{- define "productinventory.componentClientVolume" -}}
{{- if include "productinventory.componentClientTokenUrl" . }}
volumes:
- name: component-client
  secret:
    secretName: {{ .Values.security.componentClient.secretName | default (printf "%s-%s-secret" .Release.Name .Values.component.name) }}
    optional: true
{{- end }}
{{- end -}}
