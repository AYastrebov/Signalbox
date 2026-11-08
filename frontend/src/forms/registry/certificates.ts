// Stage 4's certificate kinds: certificate sources (files and ACME) and PEMs
// (specs/27-protocol-forms.md, "Stage 4", Certificates). Field names come from the schema; the
// facts beside them from shoes v0.3.7, cited by path under src/.
import { main, more } from './fields'
import type { CertSourceType, FieldSpec } from './types'

/** The certificate source types, in the order the type picker offers them. */
export const CERT_SOURCE_TYPES: Array<{ type: CertSourceType; titleKey: string }> = [
  { type: 'files', titleKey: 'forms.certSourceType.files' },
  { type: 'acme', titleKey: 'forms.certSourceType.acme' },
]

/**
 * A `certificate_source` entry's keys, by `type` (`NamedSource` and `SourceConfig`,
 * src/certificates/mod.rs:27-37, `deny_unknown_fields`). Files takes two paths, never inline
 * PEM or a PEM name (mod.rs:44-46). ACME is `AcmeConfig` (mod.rs:69-86): `state_dir` is
 * required and distinct per source (mod.rs:677); `terms_of_service` must match the
 * directory's when shoes orders (certificates/acme.rs:136-153), so the form fetches it and
 * writes it once the operator accepts.
 */
export const CERT_SOURCE_FIELDS: Record<CertSourceType, FieldSpec[]> = {
  files: [
    main('certificate_source', { label: 'certSourceName', help: true }),
    main('type', { label: 'certSourceType', help: true }),
    main('cert', { label: 'sourceCert', help: true }),
    main('key', { label: 'sourceKey', help: true }),
  ],
  acme: [
    main('certificate_source', { label: 'certSourceName', help: true }),
    main('type', { label: 'certSourceType', help: true }),
    main('domains', { widget: 'string-list', label: 'acmeDomains', help: true }),
    main('directory_url', { label: 'acmeDirectory', help: true }),
    main('contacts', { widget: 'string-list', label: 'acmeContacts', help: true }),
    main('challenge', { label: 'acmeChallenge', help: true }),
    main('terms_of_service', { label: 'acmeTerms', help: true }),
    main('state_dir', { label: 'acmeStateDir', help: true }),
    more('ca_cert', { label: 'acmeCaCert', help: true }),
  ],
}

/**
 * An ACME source's `challenge` (`ChallengeConfig`, src/certificates/mod.rs:83-87): HTTP-01
 * answers on `listen` (1-16 addresses with nonzero ports, mod.rs:469-473), TLS-ALPN-01 on a
 * TCP TLS listener that covers every domain (mod.rs:795-809).
 */
export const ACME_CHALLENGE_FIELDS: FieldSpec[] = [
  main('type', { label: 'acmeChallengeType', help: true }),
  main('listen', { widget: 'string-list', label: 'acmeListen', help: true }),
]

/** The challenge types, with what a new one of each starts with. */
export const ACME_CHALLENGE_TYPES: Array<{ type: 'http01' | 'tls_alpn01'; titleKey: string; prefill: Record<string, unknown> }> = [
  { type: 'http01', titleKey: 'forms.acmeChallengeType.http01', prefill: { listen: ['0.0.0.0:80'] } },
  { type: 'tls_alpn01', titleKey: 'forms.acmeChallengeType.tlsAlpn01', prefill: {} },
]

/**
 * The ACME directories the form offers by name (the schema's examples); anything else is
 * Other. shoes takes HTTPS, or plain HTTP to a numeric loopback address
 * (src/certificates/acme.rs:32-55).
 */
export const ACME_DIRECTORIES: Array<{ id: 'letsencrypt' | 'staging'; url: string; titleKey: string }> = [
  { id: 'letsencrypt', url: 'https://acme-v02.api.letsencrypt.org/directory', titleKey: 'forms.acmeDirectoryName.letsencrypt' },
  { id: 'staging', url: 'https://acme-staging-v02.api.letsencrypt.org/directory', titleKey: 'forms.acmeDirectoryName.staging' },
]

/**
 * A new ACME source's directory: Let's Encrypt staging, whose rate limits forgive a setup that
 * doesn't work yet (specs/27-protocol-forms.md, "Stage 5", Certificates). Production is one
 * choice in the directory picker; its certificates are the ones browsers trust.
 */
export const ACME_DEFAULT_DIRECTORY = ACME_DIRECTORIES[1].url

/**
 * A `pem` entry: a name and exactly one of `path` and `data` (src/config/types/groups.rs:560-636).
 * `path` is read as is, against shoes' working directory (src/config/pem.rs:535-540). `data`
 * may hold a private key, so it is a secret: never logged, as with generated keys.
 */
export const PEM_FIELDS: FieldSpec[] = [
  main('pem', { label: 'pemName', help: true }),
  main('path', { label: 'pemPath', help: true }),
  main('data', { label: 'pemData', help: true }),
]
