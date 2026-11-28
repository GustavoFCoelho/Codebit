plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val codebitVersionCode = (System.getenv("CODEBIT_VERSION_CODE")?.toIntOrNull() ?: 1).coerceAtLeast(1)
val codebitVersionName = System.getenv("CODEBIT_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "0.2.7"
val codebitGitSha = System.getenv("CODEBIT_GIT_SHA")?.takeIf { it.isNotBlank() } ?: "dev"
val codebitUpdateUrl = System.getenv("CODEBIT_UPDATE_URL")?.takeIf { it.isNotBlank() }
    ?: "https://github.com/GustavoFCoelho/Codebit/releases/download/android-latest/version.json"
val colabOauthClientId = System.getenv("COLAB_OAUTH_CLIENT_ID") ?: ""
val colabOauthClientSecret = System.getenv("COLAB_OAUTH_CLIENT_SECRET") ?: ""

android {
    namespace = "br.dev.codebit.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "br.dev.codebit.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = codebitVersionCode
        versionName = codebitVersionName

        buildConfigField("String", "GIT_SHA", "\"$codebitGitSha\"")
        buildConfigField("String", "UPDATE_JSON_URL", "\"$codebitUpdateUrl\"")
        buildConfigField("String", "COLAB_OAUTH_CLIENT_ID", "\"$colabOauthClientId\"")
        buildConfigField("String", "COLAB_OAUTH_CLIENT_SECRET", "\"$colabOauthClientSecret\"")
    }

    val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
    val ksPass = System.getenv("ANDROID_KEYSTORE_PASS")
    val keyAliasEnv = System.getenv("ANDROID_KEY_ALIAS")
    val keyPass = System.getenv("ANDROID_KEY_PASS")
    val hasReleaseSigning = !ksPath.isNullOrBlank() &&
        file(ksPath).exists() &&
        !ksPass.isNullOrBlank() &&
        !keyAliasEnv.isNullOrBlank() &&
        !keyPass.isNullOrBlank()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(ksPath!!)
                storePassword = ksPass
                keyAlias = keyAliasEnv
                keyPassword = keyPass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
