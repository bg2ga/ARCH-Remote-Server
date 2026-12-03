port: 7880
bind_addresses:
  - "0.0.0.0"
rtc:
  tcp_port: 7881
  port_range_start: 51000
  port_range_end: 51099
  use_external_ip: true
  advertise_internal_ip: true
  skip_external_ip_validation: true
keys:
  __LIVEKIT_API_KEY__: __LIVEKIT_API_SECRET__
room:
  auto_create: true
  empty_timeout: 60
  departure_timeout: 15
logging:
  level: info
  pion_level: error