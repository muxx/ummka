#include <libportal/portal.h>
#include <libportal-gtk3/portal-gtk3.h>

typedef void (*FileChosen)(void *data, const char *path, gboolean cancelled);

typedef struct {
    FileChosen chosen;
    void *data;
} SaveRequest;

static void file_chosen(GObject *portal, GAsyncResult *response, gpointer data) {
    g_autofree SaveRequest *request = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) result =
        xdp_portal_save_file_finish(XDP_PORTAL(portal), response, &error);
    g_auto(GStrv) uris = NULL;
    g_autofree char *host = NULL;
    g_autofree char *path = NULL;
    if (result && g_variant_lookup(result, "uris", "^as", &uris) &&
        g_strv_length(uris) == 1) {
        path = g_filename_from_uri(uris[0], &host, NULL);
    }
    request->chosen(request->data, host && g_ascii_strcasecmp(host, "localhost") ? NULL : path,
                    g_error_matches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED));
}

void ummka_choose_export(GtkWindow *window, const char *name, GCancellable *cancel,
                         FileChosen chosen, void *data) {
    g_autoptr(XdpPortal) portal = xdp_portal_new();
    XdpParent *parent = xdp_parent_new_gtk(window);
    SaveRequest *request = g_new(SaveRequest, 1);
    *request = (SaveRequest){ chosen, data };
    xdp_portal_save_file(portal, parent, g_dgettext("gtk30", "Save As"), name,
                         NULL, NULL, NULL, NULL, NULL, XDP_SAVE_FILE_FLAG_NONE,
                         cancel, file_chosen, request);
    xdp_parent_free(parent);
}
