import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.File;
import java.io.FileInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.HexFormat;
import java.util.List;

/**
 * Signs the APK built by CI with the owner's private key (which stays on this PC) and
 * verifies the result. Uses Google's apksig library (the one behind apksigner).
 *
 *   java -cp apksig.jar Sign.java <in.apk> <out.apk> <key.p12> <password-file> <minSdk>
 */
public class Sign {
    public static void main(String[] a) throws Exception {
        File in = new File(a[0]);
        File out = new File(a[1]);
        char[] password = Files.readString(Path.of(a[3])).trim().toCharArray();
        int minSdk = Integer.parseInt(a[4]);

        KeyStore ks = KeyStore.getInstance("PKCS12");
        try (FileInputStream f = new FileInputStream(a[2])) {
            ks.load(f, password);
        }
        String alias = ks.aliases().nextElement();
        PrivateKey key = (PrivateKey) ks.getKey(alias, password);
        X509Certificate cert = (X509Certificate) ks.getCertificate(alias);

        ApkSigner.SignerConfig signer = new ApkSigner.SignerConfig.Builder("GOBERT", key, List.of(cert)).build();
        new ApkSigner.Builder(List.of(signer))
            .setInputApk(in)
            .setOutputApk(out)
            .setMinSdkVersion(minSdk)
            .setV1SigningEnabled(false) // Android 7+ uses v2/v3
            .setV2SigningEnabled(true)
            .setV3SigningEnabled(true)
            .build()
            .sign();

        ApkVerifier.Result r = new ApkVerifier.Builder(out).setMinCheckedPlatformVersion(minSdk).build().verify();
        byte[] sha = java.security.MessageDigest.getInstance("SHA-256").digest(r.getSignerCertificates().get(0).getEncoded());
        System.out.println("verified=" + r.isVerified() + " v2=" + r.isVerifiedUsingV2Scheme() + " v3=" + r.isVerifiedUsingV3Scheme());
        System.out.println("cert-sha256=" + HexFormat.ofDelimiter(":").withUpperCase().formatHex(sha));
        r.getErrors().forEach(e -> System.out.println("ERROR " + e));
        r.getWarnings().forEach(w -> System.out.println("WARN " + w));
        if (!r.isVerified()) System.exit(1);
    }
}
