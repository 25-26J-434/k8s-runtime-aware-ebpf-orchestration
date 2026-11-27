{{/*
Resource names are fixed (not release-prefixed): the daemon uses hostNetwork, so only
one installation per cluster is possible anyway, and the docs/scripts refer to these names.
*/}}
{{- define "kerneleye.daemonName" -}}ebpf-daemon{{- end -}}
{{- define "kerneleye.uiName" -}}kerneleye-ui{{- end -}}
{{- define "kerneleye.mongoName" -}}kerneleye-mongo{{- end -}}

{{- define "kerneleye.chart" -}}
{{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
{{- end -}}

{{- define "kerneleye.labels" -}}
helm.sh/chart: {{ include "kerneleye.chart" . }}
app.kubernetes.io/part-of: kerneleye
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "kerneleye.daemonImage" -}}
{{ .Values.daemon.image.repository }}:{{ .Values.daemon.image.tag | default .Chart.AppVersion }}
{{- end -}}

{{- define "kerneleye.schedulerImage" -}}
{{- $repo := .Values.scheduler.image.repository | default .Values.daemon.image.repository -}}
{{- $tag := .Values.scheduler.image.tag | default .Values.daemon.image.tag | default .Chart.AppVersion -}}
{{ $repo }}:{{ $tag }}
{{- end -}}

{{- define "kerneleye.uiImage" -}}
{{ .Values.ui.image.repository }}:{{ .Values.ui.image.tag | default .Chart.AppVersion }}
{{- end -}}

{{/* In-cluster address of the daemon Service. */}}
{{- define "kerneleye.daemonHost" -}}
{{ include "kerneleye.daemonName" . }}.{{ .Release.Namespace }}.svc.{{ .Values.clusterDomain }}
{{- end -}}

{{/* Headless Service host of the bundled MongoDB. */}}
{{- define "kerneleye.mongoHost" -}}
{{ include "kerneleye.mongoName" . }}.{{ .Release.Namespace }}.svc.{{ .Values.clusterDomain }}
{{- end -}}

{{/* Comma-separated list of bundled MongoDB members (host:port). */}}
{{- define "kerneleye.mongoMembers" -}}
{{- $name := include "kerneleye.mongoName" . -}}
{{- $host := include "kerneleye.mongoHost" . -}}
{{- $members := list -}}
{{- range $i := until (int .Values.mongo.replicas) -}}
{{- $members = append $members (printf "%s-%d.%s:27017" $name $i $host) -}}
{{- end -}}
{{ join "," $members }}
{{- end -}}

{{/* MongoDB connection string used when the URI is not read from a Secret. */}}
{{- define "kerneleye.mongoUri" -}}
{{- if .Values.mongo.enabled -}}
mongodb://{{ include "kerneleye.mongoMembers" . }}/{{ .Values.mongo.database }}?replicaSet={{ .Values.mongo.replicaSetName }}
{{- else -}}
{{- required "mongo.externalUri (or mongo.existingSecret.name) is required when mongo.enabled=false" .Values.mongo.externalUri -}}
{{- end -}}
{{- end -}}

{{- define "kerneleye.useMongoSecret" -}}
{{- if and (not .Values.mongo.enabled) .Values.mongo.existingSecret.name -}}true{{- end -}}
{{- end -}}

{{/* Env var entries (MONGO_URI etc.) pointing at the configured MongoDB. */}}
{{- define "kerneleye.mongoEnv" -}}
{{- $useSecret := include "kerneleye.useMongoSecret" . -}}
{{- range $var := list "MONGODB_URI" "MONGO_URI" "ROUTING_MONGO_URI" "EXTENSION_MONGO_URI" }}
- name: {{ $var }}
{{- if $useSecret }}
  valueFrom:
    secretKeyRef:
      name: {{ $.Values.mongo.existingSecret.name }}
      key: {{ $.Values.mongo.existingSecret.key }}
{{- else }}
  value: {{ include "kerneleye.mongoUri" $ | quote }}
{{- end }}
{{- end }}
{{- range $var := list "MONGO_DB" "ROUTING_MONGO_DB" "EXTENSION_MONGO_DB" }}
- name: {{ $var }}
  value: {{ $.Values.mongo.database | quote }}
{{- end }}
- name: MONGO_COLLECTION
  value: "scaling_rules"
- name: ROUTING_MONGO_COLLECTION
  value: "routing_policies"
{{- end -}}
