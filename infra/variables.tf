# Spec 15 AC5: the values live in prod.tfvars, the one committed source (no secrets).

variable "project_id" {
  type        = string
  description = "The Google Cloud project (created by hand, runbook Part F)."
}

variable "project_number" {
  type        = string
  description = "The project number; part of the deterministic Cloud Run origin."
}

variable "region" {
  type        = string
  description = "Region for Cloud Run and Artifact Registry."
}

variable "service_name" {
  type        = string
  description = "The Cloud Run service (si-api)."
}

variable "hosting_site_id" {
  type        = string
  description = "The Firebase Hosting site id; the web origin is https://<id>.web.app."
}

variable "auth0_domain" {
  type        = string
  description = "The Auth0 tenant domain (D7: the existing tenant)."
}

variable "auth0_issuer" {
  type        = string
  description = "AUTH0_ISSUER, as render.yaml's api-shared group."
}

variable "auth0_audience" {
  type        = string
  description = "AUTH0_AUDIENCE, as render.yaml's api-shared group."
}

variable "auth0_claim_namespace" {
  type        = string
  description = "AUTH0_CLAIM_NAMESPACE, as render.yaml's api-shared group."
}

variable "github_repository" {
  type        = string
  description = "owner/repo; the only repository the CI identity accepts."
}

variable "github_repository_id" {
  type        = string
  description = "The repository's numeric id (public). The CI identity requires it too, so a re-created repository with the same name is refused."
  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_id))
    error_message = "github_repository_id must be the numeric id from `gh api repos/<owner>/<repo> --jq .id`."
  }
}

variable "billing_account_id" {
  type        = string
  description = "The billing account the $1 budget watches."
}

variable "hevy_enabled_user_ids" {
  type        = string
  default     = ""
  description = "Spec 19.0: comma-separated SIN user ids the Hevy routes answer for. Empty means the feature is off for everyone."
}

variable "sentry_api_dsn" {
  type        = string
  default     = ""
  description = "Spec 13.1: the si-api Sentry project's DSN (public). Empty means error tracking is off in production."
}

variable "sentry_boot_check" {
  type        = bool
  default     = false
  description = "Spec 13.1 AC13: true sends one sentry_boot_check event at boot. Turn it on for one deploy, then off."
}
