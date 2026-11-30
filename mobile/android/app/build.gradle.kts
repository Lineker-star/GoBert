plugins {
    id("com.android.application")
}

// Public site shown by the app. It must serve /.well-known/assetlinks.json for this app id.
val siteHost = "gobert.online"

android {
    namespace = "online.gobert.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "online.gobert.app" // permanent: changing it makes a different app
        minSdk = 24
        targetSdk = 36
        versionCode = 2 // increase for every published build
        versionName = "1.0.1"

        resValue("string", "launch_url", "https://$siteHost/fr?source=android")
        manifestPlaceholders["siteHost"] = siteHost
    }

    buildFeatures {
        resValues = true
    }

    buildTypes {
        release {
            // Built unsigned in CI, then signed on the owner's PC (sign/Sign.java), so the
            // private key is never uploaded anywhere.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
