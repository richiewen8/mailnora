// SPDX-License-Identifier: AGPL-3.0-only
//! Optional Keycloak login for explicitly linked local mailboxes.
use super::{AccessToken, AuthRequest, authentication::Authenticated};
use crate::Server;
use directory::backend::oidc::{
    OidcConfig, OpaqueValidation, OpenIdDirectory, TokenAccess, TokenContext,
};
use registry::schema::{enums::OidcUnscopedTokenPolicy, structs};
use serde::Deserialize;
use std::{collections::HashMap, sync::Arc};
use store::write::now;
use utils::outbound::OutboundPolicy;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    issuer: String,
    client_id: String,
    accounts: HashMap<String, String>,
}

pub struct Portal {
    provider: OpenIdDirectory,
    config: Config,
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
            || config.client_id.trim().is_empty()
            || config.accounts.is_empty()
            || config.accounts.iter().any(|(sub, email)| {
                sub.trim().is_empty() || !email.split_once('@').is_some_and(|(a, d)| {
                    !a.is_empty() && !d.is_empty() && !d.contains('@')
                })
            })
        {
            return Err("Expected HTTPS issuer, client_id and subject-to-mailbox bindings".into());
        }
        let provider = OpenIdDirectory::new(OidcConfig {
            issuer_url: config.issuer.clone(),
            claim_username: "sub".into(),
            username_domain: Some("sso.invalid".into()),
            claim_name: None,
            claim_groups: None,
            allow_invalid_certs: false,
            outbound: OutboundPolicy::Trusted.into(),
            accepted_audiences: vec![config.client_id.clone().into_boxed_str()].into_boxed_slice(),
            opaque_validation: OpaqueValidation::Reject,
            unscoped_tokens: OidcUnscopedTokenPolicy::Reject,
            skip_audience_validation: false,
            allow_id_token_claims: false,
            lenient_issuer_match: false,
        }).await.map_err(|err| err.to_string())?;
        let doc = &provider.discovery.document;
        if doc.issuer != config.issuer || !doc.authorization_endpoint.starts_with("https://")
            || !doc.token_endpoint.starts_with("https://") || !doc.jwks_uri.starts_with("https://")
        {
            return Err("Invalid portal discovery document".into());
        }
        Ok(Self { provider, config })
    }

    pub fn public_metadata(&self) -> serde_json::Value {
        let doc = &self.provider.discovery.document;
        serde_json::json!({
            "issuer": doc.issuer,
            "client_id": self.config.client_id,
            "authorization_endpoint": doc.authorization_endpoint,
            "token_endpoint": doc.token_endpoint,
        })
    }
}

impl Server {
    pub fn portal(&self) -> Option<&Portal> {
        // Never override an administrator's external-directory policy.
        if self.get_default_directory().is_some() {
            return None;
        }
        self.core.storage.portal.as_deref()
    }

    pub(super) async fn portal_login(
        &self, portal: &Portal, token: &str, req: &AuthRequest,
    ) -> trc::Result<Authenticated> {
        let rejected = || trc::AuthEvent::Failed.into_err().reason("Portal access denied");
        let verified = portal.provider.authenticate_token(token, &TokenContext {
            is_resource: &|_| false,
            is_first_party: &|client| client == portal.config.client_id,
            is_pages_client: &|_| false,
        }).await?;
        let exp = verified.expires_at.filter(|exp| *exp > now()).ok_or_else(rejected)?;
        if verified.access != TokenAccess::Unrestricted {
            return Err(rejected());
        }
        // Only use the immutable subject from the signed access token. No user
        // provisioning, alias resolution, role sync or password fallback.
        let payload = super::authentication::JwtClaims::decode_payload(token).ok_or_else(rejected)?;
        #[derive(Deserialize)]
        struct Claims { iss: String, sub: String, azp: String, typ: String }
        let claims: Claims = serde_json::from_slice(&payload).map_err(|_| rejected())?;
        if claims.iss != portal.config.issuer || claims.azp != portal.config.client_id
            || claims.typ != "Bearer"
        {
            return Err(rejected());
        }
        let (name, domain) = portal.config.accounts.get(&claims.sub)
            .and_then(|email| email.split_once('@')).ok_or_else(rejected)?;
        let domain = self.domain(domain).await?.ok_or_else(rejected)?;
        let id = self.account_id_from_parts(name, domain.id).await?.ok_or_else(rejected)?;
        let account = self.registry().object::<structs::Account>(id.into()).await?
            .and_then(|account| account.into_user()).ok_or_else(rejected)?;
        if account.name != name || account.domain_id.document_id() != domain.id {
            return Err(rejected());
        }
        let access_token = AccessToken::new(self.access_token(id).await?, req.remote_ip)?;
        trc::event!(Auth(trc::AuthEvent::Success), AccountId = id, SpanId = req.session_id,
            Details = "Authenticated via linked portal identity");
        Ok(Authenticated { access_token, expires_in: Some(exp.saturating_sub(now())) })
    }
}
