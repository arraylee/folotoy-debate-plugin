export type AuthFlow1Config = {
  flow: 'api'
  api_url: string
  api_key: string
  toy_sn: string
}

export type AuthFlow2Config = {
  flow: 'direct'
  toy_sn: string
  toy_key: string
}

export type PluginConfig = {
  auth: AuthFlow1Config | AuthFlow2Config
  mqtt: {
    host: string
    port: number
  }
}

/** Single device spec extracted from FlatChannelConfig */
export type DeviceSpec = {
  name: string
  soul: string
  sn: string
  key: string
  flow: 'direct' | 'api'
  api_url?: string
  api_key?: string
}

/** Flat config as stored in openclaw.json channels.folotoy */
export type FlatChannelConfig = {
  // Shared MQTT / summary settings
  mqtt_host?: string
  mqtt_port?: number
  summary_enabled?: boolean
  summary_max_chars?: number

  // Device A (required for new format)
  device_a_sn?: string
  device_a_key?: string
  device_a_name?: string
  device_a_soul?: string
  device_a_flow?: string
  device_a_api_url?: string
  device_a_api_key?: string

  // Device B (optional — enables debate/performance features)
  device_b_sn?: string
  device_b_key?: string
  device_b_name?: string
  device_b_soul?: string
  device_b_flow?: string
  device_b_api_url?: string
  device_b_api_key?: string

  // Legacy single-device fields (backward compatibility)
  flow?: string
  toy_sn?: string
  toy_key?: string
  api_url?: string
  api_key?: string
}

export const DEFAULT_API_URL = 'https://api.folotoy.cn'
export const DEFAULT_MQTT_HOST = process.env.FOLOTOY_MQTT_HOST ?? 'f.qrc92.cn'
export const DEFAULT_MQTT_PORT = 1883
export const DEFAULT_SUMMARY_ENABLED = true
export const DEFAULT_SUMMARY_MAX_CHARS = 200

/** Extract all device specs from flat config (supports both legacy and multi-device formats) */
export function getDeviceSpecs(flat: FlatChannelConfig): DeviceSpec[] {
  const devices: DeviceSpec[] = []

  if (flat.device_a_sn) {
    devices.push({
      name: flat.device_a_name ?? 'A',
      soul: flat.device_a_soul ?? '',
      sn: flat.device_a_sn,
      key: flat.device_a_key ?? '',
      flow: (flat.device_a_flow ?? 'direct') as 'direct' | 'api',
      api_url: flat.device_a_api_url,
      api_key: flat.device_a_api_key,
    })
  } else if (flat.toy_sn) {
    // Legacy single-device format
    devices.push({
      name: 'A',
      soul: '',
      sn: flat.toy_sn,
      key: flat.toy_key ?? '',
      flow: (flat.flow ?? 'direct') as 'direct' | 'api',
      api_url: flat.api_url,
      api_key: flat.api_key,
    })
  }

  if (flat.device_b_sn) {
    devices.push({
      name: flat.device_b_name ?? 'B',
      soul: flat.device_b_soul ?? '',
      sn: flat.device_b_sn,
      key: flat.device_b_key ?? '',
      flow: (flat.device_b_flow ?? 'direct') as 'direct' | 'api',
      api_url: flat.device_b_api_url,
      api_key: flat.device_b_api_key,
    })
  }

  return devices
}

/** Build PluginConfig from a DeviceSpec + shared flat config */
export function specToPluginConfig(spec: DeviceSpec, flat: FlatChannelConfig): PluginConfig {
  const auth: AuthFlow1Config | AuthFlow2Config = spec.flow === 'api'
    ? { flow: 'api', api_url: spec.api_url ?? DEFAULT_API_URL, api_key: spec.api_key ?? '', toy_sn: spec.sn }
    : { flow: 'direct', toy_sn: spec.sn, toy_key: spec.key }

  return {
    auth,
    mqtt: {
      host: flat.mqtt_host ?? DEFAULT_MQTT_HOST,
      port: flat.mqtt_port ?? DEFAULT_MQTT_PORT,
    },
  }
}

/** @deprecated Use getDeviceSpecs + specToPluginConfig instead */
export function flatToPluginConfig(flat: FlatChannelConfig): PluginConfig {
  const flow = flat.flow ?? 'direct'
  const auth = flow === 'api'
    ? { flow: 'api' as const, api_url: flat.api_url ?? DEFAULT_API_URL, api_key: flat.api_key ?? '', toy_sn: flat.toy_sn ?? '' }
    : { flow: 'direct' as const, toy_sn: flat.toy_sn ?? '', toy_key: flat.toy_key ?? '' }

  return {
    auth,
    mqtt: {
      host: flat.mqtt_host ?? DEFAULT_MQTT_HOST,
      port: flat.mqtt_port ?? DEFAULT_MQTT_PORT,
    },
  }
}
