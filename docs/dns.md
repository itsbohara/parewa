# DNS records

```sh
sudo ./parewa dns          # print the records, then check them
sudo ./parewa dns --print  # print only
```
It only reads DNS, and exits 1 if a record fails. Add the records at your DNS provider yourself. It asks `1.1.1.1` directly over port 53 (change with `--resolver` or `DNS_RESOLVER`); a new record can take as long as the old answer's TTL to show.

## Settings in `.env`
| Setting | What to put |
|---|---|
| `PUBLIC_IPV4` | The server's public address |
| `PUBLIC_IPV6` | Only if the server takes mail over IPv6. Without it, any AAAA record on the two names fails |
| `SES_DKIM_TOKENS` | SES: the three names in the identity's DKIM CNAME records, without `._domainkey…`, comma-separated |
| `SES_MAIL_FROM` | SES: the custom MAIL FROM subdomain (default `bounce.<domain>`) |
| `RELAY_SPF` | Other relays: the SPF mechanism they document, such as `include:spf.example.net` |
| `RELAY_DNS_RECORDS` | Other relays: further records, as `name TYPE value \| name TYPE value` (CNAME, TXT or MX) |

The checker cannot ask SES or a relay for these.

## What is checked
| Record | Expected |
|---|---|
| A (AAAA) of the mail and webmail names | The server's address |
| MX of the domain | `10 <mail name>`, and no other |
| SPF of the domain | One record, including the relay, ending `~all` or `-all` |
| DKIM of this server | The keys in Stalwart's zone file (Ed25519 and RSA) |
| DKIM of SES | Three CNAMEs to `<token>.dkim.amazonses.com` (the regional form is accepted) |
| SES custom MAIL FROM | MX `10 feedback-smtp.<region>.amazonses.com` and SPF TXT `v=spf1 include:amazonses.com ~all` |
| DMARC | One record with `p=none`, `quarantine` or `reject`; `none` is suggested to start |

With SES, also set the MAIL FROM subdomain on the identity in the SES console ([AWS](https://docs.aws.amazon.com/ses/latest/dg/mail-from.html)). Use it for nothing else.

Reading this server's DKIM keys needs the administrator. The checker uses `secrets/admin_password`; if you changed it, it asks, or takes `PAREWA_ADMIN_PASSWORD`. Without a terminal it cannot ask: once the first password no longer works, [set `PAREWA_ADMIN_PASSWORD`](backup.md#without-a-terminal), or the server's DKIM keys are reported as unreadable. Before `install` has finished there are no keys yet: `dns` says so, asks for no password, and prints the other records (the check counts the missing keys as a failure). With DNS managed by hand, as installed, Stalwart does not rotate these keys ([rotation](https://stalw.art/docs/mta/authentication/dkim/rotation/)).

## Another domain
Add it in the admin pages, then:
```sh
sudo ./parewa dns --domain other.example --ses-dkim-tokens name1,name2,name3
```

## Not covered
PTR (the relay sends your outbound mail), autoconfig, autodiscover, SRV, MTA-STS, TLS reporting and CAA records.
