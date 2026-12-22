import groovy.json.JsonSlurper

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// One version for the whole repository: the root package.json.
val packageJson = providers.fileContents(rootProject.layout.projectDirectory.file("../package.json")).asText.get()
val appVersion = (JsonSlurper().parseText(packageJson) as Map<*, *>)["version"] as String
val (major, minor, patch) = appVersion.split(".").map { it.toInt() }

// -PciBuild: the CI build is a separate app, so it never replaces the one with the stored PCs.
val ciBuild = providers.gradleProperty("ciBuild").isPresent

android {
    namespace = "app.headquarters.mobile"
    compileSdk {
        version = release(37) {
            minorApiLevel = 1
        }
    }

    defaultConfig {
        applicationId = "app.headquarters.mobile"
        if (ciBuild) applicationIdSuffix = ".ci"
        minSdk = 30
        targetSdk = 36
        versionCode = major * 1_000_000 + minor * 10_000 + patch
        versionName = appVersion
        resValue("string", "app_name", if (ciBuild) "Headquarters mobile CI" else "Headquarters mobile")
    }

    buildTypes {
        debug {
            isDebuggable = false
        }
    }

    buildFeatures {
        compose = true
        resValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(project(":core"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.compose.ui)
    implementation(libs.activity.compose)
}
