package com.mct.novellm;

import android.content.Context;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;

/**
 * OpenCode無料モデルの搭載。
 *
 * 公式条件「無料モデルはOpenCode本体内でのみ利用可」を満たすため、
 * クライアント偽装はせず、公式OpenCodeバイナリそのものを端末内で動かす。
 * 方式はBuddy等と同じ proot + Alpine rootfs:
 *  - proot一式はAPKのnativeLibraryDirに同梱（libproot.so等）
 *  - 初回セットアップでAlpine minirootfsと公式
 *    opencode-linux-arm64-musl.tar.gz をダウンロードして展開する
 *  - `opencode serve` をproot内で起動し、アプリはlocalhost APIで呼ぶ
 *
 * 認証なし・キーなしで起動するため無料モデルだけが使える。
 * アカウント連携やキー登録の導線は作らない（課金に滑る経路を作らない）。
 */
public class OpenCodeManager {
    static final String ALPINE_URL =
        "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/aarch64/alpine-minirootfs-3.25.0-aarch64.tar.gz";
    static final String OPENCODE_VERSION = "1.19.6";
    static final String OPENCODE_URL =
        "https://github.com/anomalyco/opencode/releases/download/v" + OPENCODE_VERSION
            + "/opencode-linux-arm64-musl.tar.gz";
    static final int PORT = 4097;

    public interface Progress {
        void onProgress(int percent, String message);
    }

    private final Context context;
    private Process serverProcess;

    public OpenCodeManager(Context context) {
        this.context = context.getApplicationContext();
    }

    private File baseDir() {
        return new File(context.getFilesDir(), "opencode");
    }

    private File rootfsDir() {
        return new File(baseDir(), "rootfs");
    }

    private File opencodeBin() {
        return new File(rootfsDir(), "usr/local/bin/opencode");
    }

    public boolean isInstalled() {
        return opencodeBin().isFile()
            && new File(rootfsDir(), "lib/ld-musl-aarch64.so.1").exists();
    }

    public boolean isRunning() {
        return serverProcess != null && serverProcess.isAlive() && healthOk();
    }

    private boolean healthOk() {
        try {
            HttpURLConnection conn = (HttpURLConnection)
                new URL("http://127.0.0.1:" + PORT + "/global/health").openConnection();
            conn.setConnectTimeout(1500);
            conn.setReadTimeout(1500);
            return conn.getResponseCode() == 200;
        } catch (Exception e) {
            return false;
        }
    }

    /** 初回セットアップ。ダウンロードと展開。失敗時は途中状態を消して再試行できるようにする。 */
    public synchronized void setup(Progress progress) throws IOException {
        if (isInstalled()) {
            progress.onProgress(100, "セットアップ済みです");
            return;
        }
        File base = baseDir();
        deleteRecursively(base);
        if (!base.mkdirs()) throw new IOException("保存先を作れませんでした");
        File alpineTar = new File(base, "alpine.tar.gz");
        File opencodeTar = new File(base, "opencode.tar.gz");
        try {
            progress.onProgress(2, "Alpine環境をダウンロード中（約4MB）");
            download(ALPINE_URL, alpineTar, (done, total) ->
                progress.onProgress(2 + scale(done, total, 8), "Alpine環境をダウンロード中"));
            progress.onProgress(12, "OpenCode本体をダウンロード中（約75MB）");
            download(OPENCODE_URL, opencodeTar, (done, total) ->
                progress.onProgress(12 + scale(done, total, 68), "OpenCode本体をダウンロード中"));
            progress.onProgress(82, "Alpine環境を展開中");
            File rootfs = rootfsDir();
            if (!rootfs.mkdirs()) throw new IOException("展開先を作れませんでした");
            extractTarGz(alpineTar, rootfs, null);
            progress.onProgress(90, "OpenCode本体を展開中");
            File binDir = new File(rootfs, "usr/local/bin");
            if (!binDir.mkdirs() && !binDir.isDirectory()) {
                throw new IOException("展開先を作れませんでした");
            }
            extractTarGz(opencodeTar, binDir, "opencode");
            if (!opencodeBin().isFile()) {
                throw new IOException("OpenCodeバイナリが見つかりませんでした");
            }
            opencodeBin().setExecutable(true, false);
            prepareRootfs(rootfs);
            alpineTar.delete();
            opencodeTar.delete();
            progress.onProgress(100, "セットアップ完了");
        } catch (IOException e) {
            deleteRecursively(base);
            throw e;
        }
    }

    private int scale(long done, long total, int span) {
        if (total <= 0) return 0;
        return (int) Math.min(span, done * span / total);
    }

    private interface DownloadProgress {
        void on(long done, long total);
    }

    private void download(String url, File dest, DownloadProgress progress) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(120000);
        conn.setRequestProperty("User-Agent", "Novellm-Android");
        int status = conn.getResponseCode();
        if (status != 200) throw new IOException("ダウンロード失敗 HTTP " + status + ": " + url);
        long total = conn.getContentLengthLong();
        long done = 0;
        try (InputStream in = new BufferedInputStream(conn.getInputStream());
             BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(dest))) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) >= 0) {
                out.write(buf, 0, n);
                done += n;
                progress.on(done, total);
            }
        }
    }

    /** tar.gz展開。onlyFile指定時はその名前のファイルだけ取り出す。 */
    private void extractTarGz(File tarGz, File destDir, String onlyFile) throws IOException {
        String destCanonical = destDir.getCanonicalPath();
        try (InputStream in = new BufferedInputStream(
                new GZIPInputStream(new BufferedInputStream(new FileInputStream(tarGz))))) {
            byte[] header = new byte[512];
            String longName = null;
            while (readFully(in, header)) {
                if (isZeroBlock(header)) break;
                String name = longName != null ? longName : tarString(header, 0, 100);
                longName = null;
                String prefix = tarString(header, 345, 155);
                if (!prefix.isEmpty()) name = prefix + "/" + name;
                long size = tarOctal(header, 124, 12);
                char type = (char) header[156];
                String linkName = tarString(header, 157, 100);
                if (type == 'L') { // GNU longname
                    longName = new String(readBytes(in, size), StandardCharsets.UTF_8).trim();
                    skipPadding(in, size);
                    continue;
                }
                boolean wanted = onlyFile == null
                    || name.equals(onlyFile) || name.endsWith("/" + onlyFile);
                File out = new File(destDir, wanted && onlyFile != null ? onlyFile : name);
                if (!out.getCanonicalPath().startsWith(destCanonical)) {
                    skipFully(in, size);
                    skipPadding(in, size);
                    continue;
                }
                switch (type) {
                    case '5': // directory
                        if (wanted) out.mkdirs();
                        skipFully(in, size);
                        break;
                    case '2': // symlink
                        if (wanted) {
                            out.getParentFile().mkdirs();
                            Files.deleteIfExists(out.toPath());
                            Files.createSymbolicLink(out.toPath(),
                                new File(linkName).toPath());
                        }
                        skipFully(in, size);
                        break;
                    case '1': // hardlink
                        if (wanted) {
                            File target = new File(destDir, linkName);
                            out.getParentFile().mkdirs();
                            Files.deleteIfExists(out.toPath());
                            if (target.isFile()) {
                                Files.copy(target.toPath(), out.toPath());
                            }
                        }
                        skipFully(in, size);
                        break;
                    case '0':
                    case '\0':
                        if (wanted) {
                            out.getParentFile().mkdirs();
                            try (BufferedOutputStream bos =
                                     new BufferedOutputStream(new FileOutputStream(out))) {
                                copyBytes(in, bos, size);
                            }
                            long mode = tarOctal(header, 100, 8);
                            if ((mode & 0100) != 0) out.setExecutable(true, false);
                        } else {
                            skipFully(in, size);
                        }
                        break;
                    default:
                        skipFully(in, size);
                        break;
                }
                skipPadding(in, size);
            }
        }
    }

    private void prepareRootfs(File rootfs) throws IOException {
        // DNS。Androidのresolverはproot内から見えないため公開DNSを書く
        writeText(new File(rootfs, "etc/resolv.conf"),
            "nameserver 1.1.1.1\nnameserver 8.8.8.8\n");
        writeText(new File(rootfs, "etc/hosts"),
            "127.0.0.1 localhost\n::1 localhost\n");
        new File(rootfs, "tmp").mkdirs();
        new File(rootfs, "root/work").mkdirs();
        new File(rootfs, "root/.config/opencode").mkdirs();
        new File(rootfs, "root/.local/share/opencode").mkdirs();
        // 認証情報は置かない。無料モデルだけが一覧に出る状態を維持する
        writeText(new File(rootfs, "root/.config/opencode/opencode.json"),
            "{\n  \"$schema\": \"https://opencode.ai/config.json\",\n"
                + "  \"autoupdate\": false,\n  \"share\": \"disabled\"\n}\n");
    }

    private void writeText(File file, String text) throws IOException {
        file.getParentFile().mkdirs();
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
    }

    /** opencode serve をproot内で起動し、healthが通るまで待つ。 */
    public synchronized void startServer() throws IOException {
        if (isRunning()) return;
        if (!isInstalled()) throw new IOException("OpenCodeが未セットアップです");
        stopServer();
        String nativeDir = context.getApplicationInfo().nativeLibraryDir;
        File tmpDir = new File(baseDir(), "tmp");
        tmpDir.mkdirs();
        List<String> cmd = new ArrayList<>();
        cmd.add(new File(nativeDir, "libproot.so").getAbsolutePath());
        cmd.add("-r");
        cmd.add(rootfsDir().getAbsolutePath());
        cmd.add("-b");
        cmd.add("/dev");
        cmd.add("-b");
        cmd.add("/proc");
        cmd.add("-b");
        cmd.add("/sys");
        cmd.add("-w");
        cmd.add("/root/work");
        cmd.add("/usr/local/bin/opencode");
        cmd.add("serve");
        cmd.add("--port");
        cmd.add(String.valueOf(PORT));
        cmd.add("--hostname");
        cmd.add("127.0.0.1");
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.environment().put("PROOT_LOADER",
            new File(nativeDir, "libproot-loader.so").getAbsolutePath());
        pb.environment().put("PROOT_TMP_DIR", tmpDir.getAbsolutePath());
        pb.environment().put("LD_LIBRARY_PATH", nativeDir);
        pb.environment().put("HOME", "/root");
        pb.environment().put("TMPDIR", "/tmp");
        pb.environment().put("TERM", "dumb");
        // 認証系の環境変数は渡さない（無料モデルのみ・課金経路なし）
        pb.environment().remove("OPENCODE_API_KEY");
        pb.redirectErrorStream(true);
        File log = new File(baseDir(), "serve.log");
        pb.redirectOutput(ProcessBuilder.Redirect.appendTo(log));
        serverProcess = pb.start();
        long deadline = System.currentTimeMillis() + 60000;
        while (System.currentTimeMillis() < deadline) {
            if (healthOk()) return;
            if (!serverProcess.isAlive()) {
                throw new IOException("OpenCodeサーバーが起動直後に終了しました。ログ: "
                    + tail(log));
            }
            try {
                Thread.sleep(500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("起動待ちが中断されました");
            }
        }
        throw new IOException("OpenCodeサーバーの起動がタイムアウトしました。ログ: " + tail(log));
    }

    public synchronized void stopServer() {
        if (serverProcess != null) {
            serverProcess.destroy();
            serverProcess = null;
        }
    }

    private String tail(File log) {
        try {
            List<String> lines = Files.readAllLines(log.toPath());
            int from = Math.max(0, lines.size() - 8);
            return String.join(" / ", lines.subList(from, lines.size()));
        } catch (Exception e) {
            return "(ログなし)";
        }
    }

    // ---- tar補助 ----
    private boolean readFully(InputStream in, byte[] buf) throws IOException {
        int off = 0;
        while (off < buf.length) {
            int n = in.read(buf, off, buf.length - off);
            if (n < 0) return off > 0;
            off += n;
        }
        return true;
    }

    private boolean isZeroBlock(byte[] header) {
        for (byte b : header) if (b != 0) return false;
        return true;
    }

    private String tarString(byte[] header, int off, int len) {
        int end = off;
        while (end < off + len && header[end] != 0) end++;
        return new String(header, off, end - off, StandardCharsets.UTF_8).trim();
    }

    private long tarOctal(byte[] header, int off, int len) {
        String s = tarString(header, off, len).trim();
        if (s.isEmpty()) return 0;
        try {
            return Long.parseLong(s, 8);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private byte[] readBytes(InputStream in, long size) throws IOException {
        byte[] data = new byte[(int) size];
        int off = 0;
        while (off < data.length) {
            int n = in.read(data, off, data.length - off);
            if (n < 0) break;
            off += n;
        }
        return data;
    }

    private void copyBytes(InputStream in, BufferedOutputStream out, long size)
            throws IOException {
        byte[] buf = new byte[65536];
        long left = size;
        while (left > 0) {
            int n = in.read(buf, 0, (int) Math.min(buf.length, left));
            if (n < 0) break;
            out.write(buf, 0, n);
            left -= n;
        }
    }

    private void skipFully(InputStream in, long size) throws IOException {
        long left = size;
        while (left > 0) {
            long skipped = in.skip(left);
            if (skipped <= 0) {
                if (in.read() < 0) break;
                skipped = 1;
            }
            left -= skipped;
        }
    }

    private void skipPadding(InputStream in, long size) throws IOException {
        long pad = (512 - (size % 512)) % 512;
        if (pad > 0) skipFully(in, pad);
    }

    private void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }
}
