// SPDX-License-Identifier: AGPL-3.0-only
//! Optional Keycloak login for local mailboxes with optional first-login provisioning.
pub mod management;
pub mod signature;
// A delegated identity exists only in a single eligible HTTP request.
// No fallback for IMAP, SMTP, OAuth token minting, websocket or background jobs.
tokio::task_local! {
    pub static ADMIN_REQUEST: std::cell::RefCell<Option<(String,String,bool)>>;
}
pub fn delegated() -> bool {
    ADMIN_REQUEST.try_with(|v| v.borrow().is_some()).unwrap_or(false)
}
pub fn delegated_owner() -> bool {
    ADMIN_REQUEST.try_with(|v| v.borrow().as_ref().is_some_and(|a| a.2)).unwrap_or(false)
}
fn valid_subject(s: &str)->bool {
    s.len()==36 && s.bytes().enumerate().all(|(i,b)| if matches!(i,8|13|18|23){b==b'-'}else{b.is_ascii_hexdigit()})
}

use super::{AccessToken, AuthRequest, authentication::Authenticated};
use crate::{Server, cache::invalidate::CacheInvalidationBuilder};
use directory::backend::oidc::{
    OidcConfig, OpaqueValidation, OpenIdDirectory, TokenAccess, TokenContext,
};
use registry::schema::{enums::OidcUnscopedTokenPolicy, structs};
use registry::{schema::prelude::Object, types::datetime::UTCDateTime};
use serde::Deserialize;
use std::{collections::HashMap, sync::Arc};
use store::registry::write::{RegistryWrite, RegistryWriteResult};
use store::{
    Subspace,
    write::{
        AnyClass, AnyKey, BatchBuilder, ValueClass, assert::AssertValue, key::SystemKind, now,
    },
};
use utils::outbound::OutboundPolicy;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    issuer: String,
    client_id: String,
    #[serde(default)]
    auto_bind_verified_email: bool,
    #[serde(default)]
    auto_create_verified_email: bool,
    #[serde(default)]
    allowed_domains: Vec<String>,
    #[serde(default)]
    default_quota_mib: u64,
    #[serde(default)]
    receive_only: bool,
    #[serde(default)]
    required_role: Option<String>,
    #[serde(default)]
    accounts: HashMap<String, String>,
}

pub struct Portal {
    provider: OpenIdDirectory,
    config: Config,
    admin: Option<(String, reqwest::Client)>,
}

impl Portal {
    pub async fn load() -> Option<Arc<Self>> {
        let path = std::env::var_os("MAILNORA_SSO_CONFIG")?;
        match Self::open(std::path::Path::new(&path)).await {
            Ok(portal) => Some(Arc::new(portal)),
            Err(err) => {
                eprintln!("Mailnora portal SSO unavailable: {err}. Local sign-in remains enabled.");
                None
            }
        }
    }

    async fn open(path: &std::path::Path) -> Result<Self, String> {
        let data = std::fs::read(path).map_err(|err| err.to_string())?;
        let config: Config = serde_json::from_slice(&data).map_err(|err| err.to_string())?;
        if !config.issuer.starts_with("https://")
            || config.client_id.trim().is_empty() || config.client_id=="tf-mail-admin"
            || (config.auto_create_verified_email && !config.auto_bind_verified_email)
            || config.default_quota_mib > 1048576
            || config.accounts.iter().any(|(sub, email)| {
                sub.trim().is_empty()
                    || !email
                        .split_once('@')
                        .is_some_and(|(a, d)| !a.is_empty() && !d.is_empty() && !d.contains('@'))
            })
        {
            return Err(
                "Expected HTTPS issuer, client_id and manual or automatic mailbox bindings".into(),
            );
        }
        let admin = match std::env::var("MAILNORA_ADMIN_DOMAIN") {
            Ok(zone) if !zone.is_empty() && zone.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
                && config.issuer.starts_with(&format!("https://id.{zone}/realms/"))
                && matches!(config.client_id.as_str(), "tf-mailnora" | "tf-stalwart") => {
                // Old manual mappings are checked against actual local roles on every login.
                if zone.split('.').any(|part|part.is_empty()||part.starts_with('-')||part.ends_with('-')){return Err("Invalid administrator domain".into());}
                Some((zone,reqwest::Client::builder().https_only(true).no_proxy()
                    .redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(5))
                    .build().map_err(|e| e.to_string())?))
            }
            Ok(_) => return Err("Invalid MAILNORA_ADMIN_DOMAIN".into()),
            Err(_) => None,
        };
        let mut audiences=vec![config.client_id.clone().into_boxed_str()];
        if admin.is_some() { audiences.push("tf-mail-admin".into()); }
        let provider = OpenIdDirectory::new(OidcConfig {
            issuer_url: config.issuer.clone(),
            claim_username: "sub".into(),
            username_domain: Some("sso.invalid".into()),
            claim_name: None,
            claim_groups: None,
            allow_invalid_certs: false,
            outbound: OutboundPolicy::Trusted.into(),
            accepted_audiences: audiences.into_boxed_slice(),
            opaque_validation: OpaqueValidation::Reject,
            unscoped_tokens: OidcUnscopedTokenPolicy::Reject,
            skip_audience_validation: false,
            allow_id_token_claims: false,
            lenient_issuer_match: false,
        })
        .await
        .map_err(|err| err.to_string())?;
        let doc = &provider.discovery.document;
        if doc.issuer != config.issuer
            || !doc.authorization_endpoint.starts_with("https://")
            || !doc.token_endpoint.starts_with("https://")
            || !doc.jwks_uri.starts_with("https://")
        {
            return Err("Invalid portal discovery document".into());
        }
        Ok(Self { provider, config, admin })
    }

    pub fn public_metadata(&self) -> serde_json::Value {
        let doc = &self.provider.discovery.document;
        serde_json::json!({
            "issuer": doc.issuer,
            "client_id": self.config.client_id,
            "admin_sso":self.admin.is_some(),
            "authorization_endpoint": doc.authorization_endpoint,
            "token_endpoint": doc.token_endpoint,
        })
    }
}

impl Server {
    pub async fn delegated_creation_domain(&self, id: u32) -> trc::Result<bool> {
        let Some((zone, _)) = self.portal().and_then(|portal| portal.admin.as_ref()) else {
            return Ok(false);
        };
        Ok(self.domain(zone).await?.is_some_and(|domain| {
            domain.id == id && domain.names.first().map(AsRef::as_ref) == Some(zone.as_str())
        }))
    }

    pub fn portal(&self) -> Option<&Portal> {
        // Never override an administrator's external-directory policy.
        if self.get_default_directory().is_some() {
            return None;
        }
        self.core.storage.portal.as_deref()
    }

    pub(super) async fn portal_login(
        &self,
        portal: &Portal,
        token: &str,
        req: &AuthRequest,
    ) -> trc::Result<Authenticated> {
        let rejected = || {
            trc::AuthEvent::Failed
                .into_err()
                .reason("Portal access denied")
        };
        let verified = portal
            .provider
            .authenticate_token(
                token,
                &TokenContext {
                    is_resource: &|_| false,
                    is_first_party: &|client| client == portal.config.client_id || (portal.admin.is_some() && client == "tf-mail-admin"),
                    is_pages_client: &|_| false,
                },
            )
            .await.map_err(|_| rejected().reason("SSO: token verification failed"))?;
        let exp = verified
            .expires_at
            .filter(|exp| *exp > now())
            .ok_or_else(rejected)?;
        if verified.access != TokenAccess::Unrestricted {
            return Err(rejected());
        }
        // Read claims only after signature, issuer and audience validation.
        let payload =
            super::authentication::JwtClaims::decode_payload(token).ok_or_else(rejected)?;
        #[derive(Deserialize)]
        struct Claims {
            iss: String,
            sub: String,
            azp: String,
            typ: String,
            email: Option<String>,
            email_verified: Option<bool>,
            realm_access: Option<RealmAccess>,
            aud: serde_json::Value,
            exp: u64,
            iat: u64,
            nbf: Option<u64>,
        }
        #[derive(Deserialize)]
        struct RealmAccess {
            roles: Vec<String>,
        }
        let claims: Claims = serde_json::from_slice(&payload).map_err(|_| rejected())?;
        let delegated = portal.admin.is_some() && claims.azp == "tf-mail-admin";
        let client = if delegated { "tf-mail-admin" } else { &portal.config.client_id };
        if claims.sub.trim().is_empty()
            || claims.sub.len() > 255
            || claims.iss != portal.config.issuer
            || claims.azp != client
            || claims.typ != "Bearer"
            || claims.exp <= now()
            || claims.iat > now() + 30
            || claims.iat >= claims.exp
            || claims.nbf.is_some_and(|t| t > now())
            || !(claims.aud == client
                || claims
                    .aud
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v == client)))
            || !delegated && portal.config.required_role.as_ref().is_some_and(|role| {
                !claims
                    .realm_access
                    .as_ref()
                    .is_some_and(|r| r.roles.contains(role))
            })
        {
            return Err(rejected());
        }
        // A separate PKCE client and live TrustForge approval are both required.
        // Never fall back to employee auto-binding for a delegated token.
        let personal = !delegated && portal.admin.as_ref().is_some_and(|(zone,_)|
            claims.email.as_deref()==Some(format!("admin@{zone}").as_str()));
        if delegated || personal {
            let (zone, http) = portal.admin.as_ref().ok_or_else(rejected)?;
            if !valid_subject(&claims.sub)||ADMIN_REQUEST.try_with(|_|()).is_err(){return Err(rejected());}
            if delegated { ADMIN_REQUEST.with(|v| *v.borrow_mut()=Some((claims.iss.clone(),claims.sub.clone(),false))); }
            let digest = std::env::var("MAILNORA_PROVISION_HASH").map_err(|_| rejected())?;
            if digest.len()!=64||!digest.bytes().all(|b| b.is_ascii_digit()||matches!(b,b'a'..=b'f')){return Err(rejected());}
            let body = serde_json::json!({"issuer":claims.iss,"subject":claims.sub,"issued":claims.iat});
            let route=if personal {"owner-inbox"} else {"mail-admin/check"};
            let decision = http.post(format!("https://portal.{zone}/api/v1/{route}"))
                .header("X-Mailnora-Proof",digest).header("Content-Type","application/json")
                .header("Cache-Control", "no-store, no-cache")
                .body(body.to_string()).send().await.map_err(|_| rejected().reason("TrustForge decision unavailable"))?;
            // Require a fresh, unambiguous response even when the management session is already open.
            let headers = decision.headers();
            let mut approvals = headers.get_all("x-mailnora-decision").iter();
            if exp <= now() || decision.status().as_u16() != 204
                || headers.contains_key("age")
                || approvals.next().is_none_or(|value| value != "approved")
                || approvals.next().is_some()
            {
                return Err(rejected().reason("TrustForge administrator access denied"));
            }
            // Request-scoped management identity. Never open a local mailbox, including
            // the emergency administrator. The issuer and subject stay in ADMIN_REQUEST.
            use registry::schema::enums::Permission;
            use registry::types::EnumImpl;
            if self.registry().is_bootstrap_mode() || exp <= now() { return Err(rejected()); }
            let mut levels=headers.get_all("x-mailnora-scope").iter();
            let owner=levels.next().is_some_and(|v|v=="system") && levels.next().is_none();
            if personal {
                if !owner || !self.store().is_same(self.registry().store()) {return Err(rejected());}
                let address=format!("admin@{zone}");
                let domain=self.domain(zone).await?.ok_or_else(rejected)?;
                if domain.names.first().map(AsRef::as_ref)!=Some(zone.as_str()) ||
                    portal.config.accounts.values().any(|a| a.eq_ignore_ascii_case(&address)) {return Err(rejected());}
                let id=self.account_id_from_parts("admin",domain.id).await?.ok_or_else(rejected)?;
                let account=self.registry().object::<structs::Account>(id.into()).await?
                    .and_then(|a|a.into_user()).ok_or_else(rejected)?;
                if account.name!="admin" || account.domain_id.document_id()!=domain.id ||
                    self.portal_read(management::flag(SystemKind::PortalSuspended,id)).await?.is_some() ||
                    self.portal_read(management::flag(SystemKind::PortalFrozen,id)).await?.is_some() {return Err(rejected());}
                let local=AccessToken::new(self.access_token(id).await?,req.remote_ip)?;
                if !local.has_permission(Permission::Authenticate) || !local.has_permission(Permission::JmapEmailGet) {return Err(rejected());}
                let mut key=vec![SystemKind::PortalSubject as u8];
                key.extend_from_slice(&(claims.iss.len() as u32).to_be_bytes());
                key.extend_from_slice(claims.iss.as_bytes());
                key.extend_from_slice(claims.sub.as_bytes());
                let link=binding_owner(&claims.iss,&claims.sub,&address,account.created_at.timestamp());
                match (self.portal_read(key.clone()).await?,self.portal_read(mailbox_key(id)).await?) {
                    (None,None)=>{
                        let mut batch=BatchBuilder::new();
                        reserve_binding(&mut batch,key,&address,id,&link);
                        self.store().write_batch(&mut batch).await?;
                    }
                    (Some(a),Some(b)) if a==address && b==link=>(),
                    _=>return Err(rejected()),
                }
                // Build a separate account-only token without groups, delegation, credentials or system capabilities.
                let access_token=AccessToken::from_permissions(id,Permission::ALL.iter().copied().filter(|p|{
                    let n=p.as_str();
                    local.has_permission(*p) && (matches!(*p,Permission::Authenticate|Permission::EmailSend|Permission::JmapCoreEcho|Permission::JmapIdentityGet|Permission::JmapIdentityChanges)
                        || ["jmapMailbox","jmapThread","jmapEmail","jmapSearchSnippet","jmapBlob","jmapQuota","jmapPrincipal","jmapAddressBook","jmapContact","jmapCalendar"].iter().any(|s|n.starts_with(*s)))
                }));
                return Ok(Authenticated{access_token,expires_in:Some(exp.saturating_sub(now()))});
            }
            let access_token = if owner {
                ADMIN_REQUEST.with(|v| if let Some(a)=v.borrow_mut().as_mut(){a.2=true;});
                AccessToken::from_permissions(u32::MAX - 1, Permission::ALL.iter().copied().filter(|p|{
                    let n=p.as_str();
                    n.starts_with("sys") || n.starts_with("action") ||
                        matches!(*p,Permission::Authenticate|Permission::JmapCoreEcho)
                }))
            } else { AccessToken::from_permissions(u32::MAX - 1, [
                Permission::Authenticate, Permission::JmapCoreEcho,
                Permission::SysAccountGet, Permission::SysAccountQuery,
                Permission::SysDomainGet, Permission::SysDomainQuery,
                Permission::SysRoleGet, Permission::SysRoleQuery,
            ]) };
            trc::event!(Auth(trc::AuthEvent::Success), SpanId = req.session_id,
                Details = "TrustForge approved mail administrator", Reason = claims.sub);
            return Ok(Authenticated { access_token, expires_in: Some(exp.saturating_sub(now())) });
        }
        let policy = self.portal_policy(portal).await?;
        let manual = portal.config.accounts.get(&claims.sub);
        let mut pending = None;
        let address = if let Some(address) = manual {
            if claims.email_verified != Some(true)
                || !claims.email.as_ref().is_some_and(|email| email.eq_ignore_ascii_case(address)) {
                return Err(rejected().reason("SSO: manual binding requires verified email"));
            }
            address.clone()
        } else {
            if claims.email_verified != Some(true)
                || claims.email.as_ref().is_none_or(String::is_empty)
            {
                return Err(rejected().reason("SSO: verified email required"));
            }
            if !policy.auto_bind_verified_email {
                return Err(rejected());
            }
            // The issuer is part of the identity. Length-prefix it to avoid ambiguous keys.
            let mut key = vec![SystemKind::PortalSubject as u8];
            key.extend_from_slice(&(claims.iss.len() as u32).to_be_bytes());
            key.extend_from_slice(claims.iss.as_bytes());
            key.extend_from_slice(claims.sub.as_bytes());
            let existing = self
                .store()
                .get_value_fresh::<String>(AnyKey {
                    subspace: Subspace::System,
                    key: &key,
                })
                .await?;
            let address = if let Some(address) = existing {
                if !claims
                    .email
                    .as_ref()
                    .is_some_and(|email| email.eq_ignore_ascii_case(&address))
                {
                    return Err(rejected().reason("SSO: verified address changed"));
                }
                address
            } else {
                let email = claims.email.ok_or_else(rejected)?;
                if email.len() > 254 || email.chars().any(|c| c.is_control() || c.is_whitespace()) {
                    return Err(rejected());
                }
                pending = Some(key);
                email.to_ascii_lowercase()
            };
            if portal
                .config
                .accounts
                .values()
                .any(|a| a.eq_ignore_ascii_case(&address))
            {
                return Err(rejected());
            }
            address
        };
        let (name, host) = address.split_once('@').ok_or_else(rejected)?;
        if portal.admin.is_some() && name.eq_ignore_ascii_case("admin") {return Err(rejected());}
        if manual.is_none() && !policy.allows(host) {
            return Err(rejected().reason("SSO: mailbox domain denied"));
        }
        let domain = self.domain(host).await?.ok_or_else(rejected)?;
        let id = match self.account_id_from_parts(name, domain.id).await? {
            Some(id) => id,
            None if policy.auto_create_verified_email
                && pending.is_some()
                && domain.names.first().map(AsRef::as_ref) == Some(host)
                && valid_new_mailbox(name)
                && self.store().is_same(self.registry().store()) =>
            {
                // Only a new, verified subject can provision. A deleted mailbox
                // with an existing subject binding must never be recreated here.
                let subject = pending.take().ok_or_else(rejected)?;
                let created_at = UTCDateTime::now();
                let timestamp = created_at.timestamp();
                let object = Object::from(structs::Account::User(structs::UserAccount {
                    name: name.to_owned(),
                    domain_id: domain.id.into(),
                    roles: structs::UserRoles::User,
                    quotas: policy.quotas(),
                    permissions: management::employee_permissions(policy.receive_only),
                    created_at,
                    ..Default::default()
                }));
                let result = self
                    .registry()
                    .write_with_batch(RegistryWrite::insert(&object), |id, batch| {
                        let owner = binding_owner(&claims.iss, &claims.sub, &address, timestamp);
                        reserve_binding(batch, subject, &address, id.document_id(), &owner);
                    })
                    .await;
                let id = match result {
                    Ok(RegistryWriteResult::Success(id)) => id.document_id(),
                    Ok(_) => return Err(rejected()),
                    Err(err) if err.is_assertion_failure() => return Err(rejected()),
                    Err(err) => return Err(err),
                };
                let mut invalidator = CacheInvalidationBuilder::default();
                invalidator.process_create(&object);
                self.invalidate_caches(invalidator).await?;
                trc::event!(
                    Auth(trc::AuthEvent::Success),
                    AccountId = id,
                    SpanId = req.session_id,
                    Details = "Provisioned ordinary mailbox via portal"
                );
                id
            }
            None => return Err(rejected().reason("SSO: no matching employee mailbox or provisioning disabled")),
        };

        let account = self
            .registry()
            .object::<structs::Account>(id.into())
            .await?
            .and_then(|account| account.into_user())
            .ok_or_else(rejected)?;
        if account.name != name || account.domain_id.document_id() != domain.id {
            return Err(rejected());
        }
        let access_token = AccessToken::new(self.access_token(id).await?, req.remote_ip)?;
        if portal.admin.is_some() && (!management::is_employee(&account)
            || access_token.has_permission(registry::schema::enums::Permission::SysAccountUpdate)
            || access_token.has_permission(registry::schema::enums::Permission::SysSystemSettingsUpdate)
            || access_token.has_permission(registry::schema::enums::Permission::Impersonate)) {return Err(rejected());}
        if manual.is_none() {
            if domain.names.first().map(AsRef::as_ref) != Some(host)
                || !matches!(account.roles, structs::UserRoles::User)
                || !management::is_employee(&account)
                || self
                    .portal_read(management::flag(SystemKind::PortalSuspended, id))
                    .await?
                    .is_some()
            {
                return Err(rejected());
            }
            let owner = binding_owner(
                &claims.iss,
                &claims.sub,
                &address,
                account.created_at.timestamp(),
            );
            if let Some(subject) = pending {
                let mut batch = BatchBuilder::new();
                reserve_binding(&mut batch, subject, &address, id, &owner);
                match self.store().write_batch(&mut batch).await {
                    Ok(_) => (),
                    Err(err) if err.is_assertion_failure() => return Err(rejected()),
                    Err(err) => return Err(err),
                }
            } else if self
                .store()
                .get_value_fresh::<String>(AnyKey {
                    subspace: Subspace::System,
                    key: mailbox_key(id),
                })
                .await?
                .as_ref()
                != Some(&owner)
            {
                return Err(rejected());
            }
        }
        trc::event!(
            Auth(trc::AuthEvent::Success),
            AccountId = id,
            SpanId = req.session_id,
            Details = "Authenticated via linked portal identity"
        );
        Ok(Authenticated {
            access_token,
            expires_in: Some(exp.saturating_sub(now())),
        })
    }
}

fn valid_new_mailbox(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !matches!(
            name,
            "admin" | "administrator" | "postmaster" | "abuse" | "root"
        )
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn binding_owner(issuer: &str, subject: &str, address: &str, created: i64) -> String {
    serde_json::json!([issuer, subject, address, created]).to_string()
}

fn mailbox_key(id: u32) -> Vec<u8> {
    let mut key = vec![SystemKind::PortalMailbox as u8];
    key.extend_from_slice(&id.to_be_bytes());
    key
}

fn reserve_binding(
    batch: &mut BatchBuilder,
    subject: Vec<u8>,
    address: &str,
    id: u32,
    owner: &str,
) {
    for (key, value) in [(subject, address), (mailbox_key(id), owner)] {
        let class = ValueClass::Any(AnyClass {
            subspace: Subspace::System,
            key,
        });
        batch
            .assert_value(class.clone(), AssertValue::None)
            .set(class, value.as_bytes().to_vec());
    }
}
