// The desired state of Stalwart. This file and install.go are part of the
// installer's fingerprint: changing either makes the next run apply again.
package main

import "os"

// Where compose.yaml mounts secrets/ files inside the Stalwart container.
func relaySecretPath() string {
	return or(os.Getenv("PAREWA_RELAY_SECRET_PATH"), "/run/secrets/relay_password")
}

func backupSecretPath() string {
	return or(os.Getenv("PAREWA_BACKUP_SECRET_PATH"), "/run/secrets/backup_secret_key")
}

func backupKeyPath() string {
	return or(os.Getenv("PAREWA_BACKUP_KEY_PATH"), "/run/secrets/backup_key")
}

const backupKeyName = "parewa-backup"

type m = map[string]any

func upsert(kind string, match []string, values m) m {
	return m{"@type": "upsert", "object": kind, "matchOn": match, "value": values}
}

func update(kind string, values m) m {
	return m{"@type": "update", "object": kind, "value": values}
}

// existing holds the IDs of what is already on the server; "" means absent.
type existing struct{ domainID, acmeID, keyID string }

// backupPlan sets up Stalwart's own backup: encrypted, uploaded with s3:PutObject only.
func backupPlan(s Settings, keyID string) []m {
	if s.BackupBucket == "" {
		// Turn off what an earlier run set up; leave other people's settings alone.
		if keyID == "" {
			return nil
		}
		return []m{update("DataRetention", m{"backupTarget": m{"@type": "Disabled"}})}
	}
	var plan []m
	key := keyID
	if key == "" {
		key = "#parewa-backup-key"
		plan = append(plan, m{"@type": "create", "object": "SymmetricKey", "value": m{"parewa-backup-key": m{
			"description": backupKeyName, "key": m{"@type": "File", "filePath": backupKeyPath()}}}})
	}
	target := m{"@type": "S3", "bucket": s.BackupBucket, "keyPrefix": s.BackupPrefix,
		"region":      m{"@type": "Custom", "url": s.BackupEndpoint, "region": s.BackupRegion},
		"accessKeyId": m{"@type": "Value", "value": s.BackupAccessKeyID},
		"secretKey":   m{"@type": "File", "filePath": backupSecretPath()}, "allowInvalidCerts": false}
	return append(plan, update("DataRetention", m{
		"backupTarget": target, "backupEncryptionKey": key,
		"backupSchedule": m{"@type": "Daily", "hour": 3, "minute": 0}, "backupVerify": "full"}))
}

// buildPlan is the desired state. Objects the admin may have edited are only created if absent.
func buildPlan(s Settings, have existing, adminPassword string) []m {
	var plan []m
	acme := have.acmeID
	contact := m{s.ACMEEmail: true}
	if acme == "" {
		acme = "#parewa-acme"
		plan = append(plan, m{"@type": "create", "object": "AcmeProvider", "value": m{"parewa-acme": m{
			"description": "parewa", "directory": s.ACMEDirectory, "challengeType": "Http01",
			"contact": contact}}})
	} else {
		plan = append(plan, m{"@type": "update", "object": "AcmeProvider", "id": have.acmeID,
			"value": m{"contact": contact}})
	}
	domain := m{"name": s.MailDomain, "certificateManagement": m{"@type": "Automatic", "acmeProviderId": acme,
		"subjectAlternativeNames": m{s.MailHostname: true}}}
	domainID := have.domainID
	if domainID == "" {
		domainID = "#parewa-domain"
		domain["dkimManagement"] = m{"@type": "Automatic"}
		domain["dnsManagement"] = m{"@type": "Manual"}
	}
	plan = append(plan, upsert("Domain", []string{"name"}, m{"parewa-domain": domain}))
	if adminPassword != "" {
		plan = append(plan, m{"@type": "create", "object": "Account", "value": m{"parewa-admin": m{
			"@type": "User", "name": s.AdminUser, "domainId": domainID,
			"roles":       m{"@type": "Admin"},
			"credentials": m{"0": m{"@type": "Password", "secret": adminPassword}}}}})
	}

	auth := m{"@type": "Basic", "username": s.RelayUsername,
		"secret": m{"@type": "File", "filePath": relaySecretPath()}}
	plan = append(plan,
		upsert("Tracer", []string{"@type"}, m{"parewa-log": m{"@type": "Stdout", "enable": true,
			"level": "info", "ansi": false}}),
		update("SystemSettings", m{"defaultHostname": s.MailHostname, "defaultDomainId": domainID}),
		update("Http", m{"clientIpSource": "xForwardedFor"}),
		// Webmail signs in from one address for everyone, so a ban must not be permanent.
		update("Security", m{"authBanPeriod": 3600000}),
		update("Encryption", m{"atRestEnable": false}),
		// DANE and MTA-STS describe a recipient's MX hosts, not a relay.
		upsert("MtaTlsStrategy", []string{"name"}, m{"parewa-tls": m{
			"name": "relay", "startTls": "require", "allowInvalidCerts": false,
			"dane": "disable", "mtaSts": "disable"}}),
		upsert("MtaRoute", []string{"name"}, m{
			"parewa-local": m{"@type": "Local", "name": "local"},
			"parewa-relay": m{"@type": "Relay", "name": "relay", "protocol": "smtp",
				"host": s.RelayHost, "port": s.RelayPort,
				"implicitTls": s.RelayImplicit, "allowInvalidCerts": false, "auth": auth}}),
		// The TLS expression is a constant: the stock one retries a TLS failure
		// with certificate checking off, which would hand over the relay password.
		update("MtaOutboundStrategy", m{
			"route": m{"match": m{"0": m{"if": "is_local_domain(rcpt_domain)", "then": "'local'"}},
				"else": "'relay'"},
			"tls": m{"match": m{}, "else": "'relay'"}}),
	)
	return append(plan, backupPlan(s, have.keyID)...)
}
