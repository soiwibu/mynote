plugins { id("com.android.application") }

android {
    namespace = "com.mynote.app"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.mynote.app"
        minSdk = 26
        targetSdk = 34
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        // shown in the app's version box, e.g. "19 · 2026-12-01 15:30" (BUILD_STAMP is set by the build workflow, Vancouver time)
        versionName = (System.getenv("GITHUB_RUN_NUMBER") ?: "0") + (System.getenv("BUILD_STAMP")?.let { " · $it" } ?: "")
    }
    signingConfigs {
        create("release") {
            storeFile = file("mynote.jks")
            storePassword = "mynote-shell"
            keyAlias = "mynote"
            keyPassword = "mynote-shell"
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.android.gms:play-services-auth:21.2.0")
}
