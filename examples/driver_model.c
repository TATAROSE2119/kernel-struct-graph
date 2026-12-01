/* Small, self-contained C fixture; these are NOT Linux kernel declarations.
 * Analyze this file with Kernel Struct Graph: Analyze Current C File.
 * Use -target i386-unknown-linux-gnu to compare a 32-bit ABI.
 */

typedef unsigned int u32;
struct device;
struct device_driver;

struct pci_device_id {
    u32 vendor;
    u32 device;
    unsigned long driver_data;
};

struct bus_type {
    const char *name;
    struct device *dev_root;
    int (*match)(struct device *, struct device_driver *);
};

struct device_driver {
    const char *name;
    const struct bus_type *bus;
    unsigned char suppress_bind_attrs;
    int (*probe)(struct device *);
};

struct pci_driver {
    const char *name;
    const struct pci_device_id *id_table;
    int (*probe)(struct device *, const struct pci_device_id *);
    struct device_driver driver;
};

struct device {
    struct device *parent;
    const struct bus_type *bus;
    struct device_driver *driver;
};

union register_value {
    unsigned int raw;
    unsigned char bytes[4];
};

typedef struct {
    unsigned int enabled : 1;
    unsigned int mode : 3;
    unsigned int reserved : 4;
    unsigned char tag;
    union register_value value;
    struct device *ports[2];
    unsigned char payload[];
} layout_example;

struct __attribute__((packed)) packed_example {
    unsigned char tag;
    unsigned int value;
};
